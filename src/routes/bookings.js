const express = require("express");
const mongoose = require("mongoose");
const Event = require("../models/Event");
const Booking = require("../models/Booking");
const { authMiddleware } = require("../middleware/authMiddleware");
const nodemailer = require("nodemailer");
const User = require("../models/User");
const BookingHistory = require("../models/BookingHistory");
const { redisClient } = require("../redisClient.js");
const router = express.Router();

const transporter = nodemailer.createTransport({
  // service: "Gmail",
  host: 'smtp.gmail.com',
  port: 465,
  secure: true, 
  auth: {
    user: process.env.EMAIL_USER,
    pass: process.env.EMAIL_PASS
  },
});

// Book multiple tickets (all-or-nothing)
router.post("/:eventId/book", authMiddleware, async (req, res) => {
  const session = await mongoose.startSession();
  session.startTransaction();

  try {
    const { tickets } = req.body;
    if (!tickets || tickets <= 0) {
      await session.abortTransaction();
      return res.status(400).json({ msg: "Invalid ticket quantity" });
    }

    const event = await Event.findById(req.params.eventId).session(session);
    if (!event) {
      await session.abortTransaction();
      return res.status(404).json({ msg: "Event not found" });
    }

    await redisClient.del(`events:list:admin`);
    await redisClient.del(`events:list:user`);
    await redisClient.del(`event:${event._id}:admin`);
    await redisClient.del(`event:${event._id}:user`);
    await redisClient.del(`bookings:user:${req.user.id}`);
    // After successful booking
    await redisClient.del("analytics:total-bookings");
    await redisClient.del("analytics:cancellation-rate:global");
    await redisClient.del("analytics:cancellation-rates:all");
    await redisClient.del(`analytics:cancellation-rate:${event._id}`);

    // Daily stats for this date
    const todayKey = new Date().toISOString().split("T")[0];
    await redisClient.del(`analytics:daily-bookings:overall:${todayKey}`);
    await redisClient.del(`analytics:daily-bookings:event-wise:${todayKey}`);
    await redisClient.del(`analytics:daily-bookings:event:${event._id}:${todayKey}`);
    // Check if seats are available
    if (event.bookedSeats + tickets <= event.capacity) {
      // Find or create booking doc
      let booking = await Booking.findOne({
        user: req.user.id,
        event: event._id
      }).session(session);

      if (!booking) {
        booking = new Booking({
          user: req.user.id,
          event: event._id,
          ticketsBooked: tickets
        });
      } else {
        booking.ticketsBooked += tickets;
      }

      await booking.save({ session });

      event.bookedSeats += tickets;
      await event.save({ session });

            const today = new Date();
      today.setHours(0, 0, 0, 0);

      let history = await BookingHistory.findOne({ event: event._id, createdDate: today }).session(session);
      if (!history) {
        history = new BookingHistory({ event: event._id, createdDate: today });
      }
      history.ticketsBooked += tickets;
      await history.save({ session });

      await session.commitTransaction();
      session.endSession();
      
      return res.status(201).json({
        msg: `Successfully booked ${tickets} ticket${tickets > 1 ? "s" : ""}`,
        booking
      });
    }

    // Not enough seats → waitlist
    event.waitlist.push({
      user: req.user.id,
      ticketsRequested: tickets
    });

    await event.save({ session });

    await session.commitTransaction();
    session.endSession();

    res.status(200).json({ msg: "Not enough seats. Added to waitlist." });

  } catch (err) {
    try{
    await session.abortTransaction();
    } catch(e){
        
    }
    session.endSession();
    res.status(500).json({ msg: "Server error", error: err.message });
  }
});

// Cancel tickets (user can cancel their own bookings)
router.post("/:eventId/cancel", authMiddleware, async (req, res) => {
  const session = await mongoose.startSession();
  session.startTransaction();

  try {
    const { tickets } = req.body;
    if (!tickets || tickets <= 0) {
      await session.abortTransaction();
      return res.status(400).json({ msg: "Invalid ticket quantity" });
    }

    const event = await Event.findById(req.params.eventId).session(session);
    if (!event) {
      await session.abortTransaction();
      return res.status(404).json({ msg: "Event not found" });
    }

    // Find user's confirmed booking
    let booking = await Booking.findOne({
      user: req.user.id,
      event: event._id
    }).session(session);
    if (!booking || booking.ticketsBooked < tickets) {
      await session.abortTransaction();
      return res.status(400).json({ msg: "You don't have that many tickets booked" });
    }

    // Reduce tickets
    booking.ticketsBooked -= tickets;
    booking.ticketsCancelled += tickets;
    event.bookedSeats -= tickets;

    await redisClient.del(`events:list:admin`);
    await redisClient.del(`events:list:user`);
    await redisClient.del(`event:${event._id}:admin`);
    await redisClient.del(`event:${event._id}:user`);
    await redisClient.del(`bookings:user:${req.user.id}`);
    // After successful booking
    await redisClient.del("analytics:total-bookings");
    await redisClient.del("analytics:cancellation-rate:global");
    await redisClient.del("analytics:cancellation-rates:all");
    await redisClient.del(`analytics:cancellation-rate:${event._id}`);

    // Daily stats for this date
    const todayKey = new Date().toISOString().split("T")[0];
    await redisClient.del(`analytics:daily-bookings:overall:${todayKey}`);
    await redisClient.del(`analytics:daily-bookings:event-wise:${todayKey}`);
    await redisClient.del(`analytics:daily-bookings:event:${event._id}:${todayKey}`);

    await booking.save({ session });

        // Promote waitlisted users in batch

    const today = new Date();
    today.setHours(0, 0, 0, 0);

    let history = await BookingHistory.findOne({ event: event._id, createdDate: today }).session(session);
    if (!history) {
    history = new BookingHistory({ event: event._id, createdDate: today });
    }
    history.ticketsCancelled += tickets;
    await history.save({ session });

    const promotable = [];
    const promotedUsers = [];
    let totalSeatsFilled = 0;

    for (let i = 0; i < event.waitlist.length; i++) {
      const request = event.waitlist[i];
      const available = event.capacity - (event.bookedSeats + totalSeatsFilled);

      if (request.ticketsRequested <= available) {
        promotable.push(request);
        promotedUsers.push(request.user);
        totalSeatsFilled += request.ticketsRequested;
      }
      // If request doesn't fit, skip it and check next requests
    }

    if (promotable.length > 0) {
      // Prepare bulk write for Booking collection
      const bulkOps = promotable.map(req => ({
        updateOne: {
          filter: { user: req.user, event: event._id },
          update: { $inc: { ticketsBooked: req.ticketsRequested } },
          upsert: true
        }
      }));

      await Booking.bulkWrite(bulkOps, { session });

      // Remove promoted users from waitlist
      event.waitlist = event.waitlist.filter(req => !promotable.includes(req));

      // Update bookedSeats
      event.bookedSeats += totalSeatsFilled;
        let history = await BookingHistory.findOne({ event: event._id, createdDate: today }).session(session);
        if (!history) {
        history = new BookingHistory({ event: event._id, createdDate: today });
        }

        // Total tickets booked for promoted users
        const promotedTickets = promotable.reduce((sum, req) => sum + req.ticketsRequested, 0);
        history.ticketsBooked += promotedTickets;

        await history.save({ session });
    }

    await event.save({ session });
    await session.commitTransaction();
    session.endSession();

    if (promotedUsers.length > 0) {
  try {
    const users = await Promise.all(
      promotedUsers.map(userId => User.findById(userId, "email name"))
    );
    const emailPromises = users
      .filter(Boolean)
      .map(user =>
      transporter.sendMail({
        from: `"Evently Platform" <${process.env.EMAIL_USER}>`,
        to: user.email,
        subject: `🎉 Your waitlisted tickets for ${event.title} are now confirmed!`,
        text: `Hello ${user.name || "User"},\n\nGood news! Your waitlisted tickets for the event "${event.title}" have been confirmed.\n\nEnjoy the event!\n\n- Evently Platform`
      }));
    await Promise.all(emailPromises);
  } catch (emailErr) {
    console.error("❌ Email sending failed:", emailErr.message);
  }
}

    res.status(200).json({ msg: `Cancelled ${tickets} ticket${tickets > 1 ? "s" : ""}` });

  } catch (err) {
    if (session.inTransaction()) {
        await session.abortTransaction();
    }
    session.endSession();
    res.status(500).json({ msg: "Server error", error: err.message });
  }
});

router.get("/my", authMiddleware, async (req, res) => {
  try {
    const cacheKey = `bookings:user:${req.user.id}`;
    const cached = await redisClient.get(cacheKey);
    if (cached) return res.json(JSON.parse(cached));
    const bookings = await Booking.find({ 
        user: req.user.id,
        ticketsBooked: { $gt: 0 }   // only show active bookings
      })
      .populate("event", "title date location")
      .select("ticketsBooked bookedAt")
      .sort({ bookedAt: -1 });
    await redisClient.setEx(cacheKey, 60, JSON.stringify(bookings));
    res.json(bookings);
  } catch (err) {
    res.status(500).json({ msg: "Server error" });
  }
});

module.exports = router;