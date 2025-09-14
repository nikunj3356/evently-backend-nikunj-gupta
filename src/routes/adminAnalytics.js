const express = require("express");
const router = express.Router();
const Booking = require("../models/Booking");
const Event = require("../models/Event");
const BookingHistory = require("../models/BookingHistory");
const mongoose = require("mongoose");
const {redisClient} = require("../redisClient.js");

// GET all analytics like total bookings, most popular events and capacity utilisation
router.get("/", async (req, res) => {
  try {
    const cacheKey = "analytics:total-bookings";
    const cached = await redisClient.get(cacheKey);

    if (cached) return res.json(JSON.parse(cached));
    // 1. Total bookings
    const totalBookings = await Booking.aggregate([
      { $group: { _id: null, total: { $sum: "$ticketsBooked" } } }
    ]);

    // 2. Top 5 popular events by total tickets booked
    const popularEvents = await Booking.aggregate([
      { $group: { _id: "$event", totalTickets: { $sum: "$ticketsBooked" } } },
      { $sort: { totalTickets: -1 } },
      { $limit: 5 },
      {
        $lookup: {
          from: "events",
          localField: "_id",
          foreignField: "_id",
          as: "eventDetails"
        }
      },
      { $unwind: "$eventDetails" },
      {
        $project: {
          _id: 0,
          eventId: "$eventDetails._id",
          title: "$eventDetails.title",
          totalTickets: 1
        }
      }
    ]);

    // 3. Capacity utilization per event
    const capacityUtilisation = await Event.aggregate([
      {
        $project: {
          _id: 1,
          title: 1,
          capacity: 1,
          bookedSeats: 1,
          utilisation: {
            $cond: [
              { $eq: ["$capacity", 0] },
              0,
              { $multiply: [{ $divide: ["$bookedSeats", "$capacity"] }, 100] }
            ]
          }
        }
      },
      { $sort: { utilisation: -1 } }
    ]);
    const responseData = {
      totalBookings: totalBookings[0]?.total || 0,
      popularEvents,
      capacityUtilisation
    };
    await redisClient.setEx(cacheKey, 60, JSON.stringify(responseData));

    res.json(responseData);
  } catch (err) {
    console.error("❌ Stats API failed:", err.message);
    res.status(500).json({ msg: "Server error", error: err.message });
  }
});

// GET overall cancellation-rate on the platform
router.get("/cancellation-rate", async (req, res) => {
  try {

    const cacheKey = "analytics:cancellation-rate:global";
    const cached = await redisClient.get(cacheKey);
    if (cached) return res.json(JSON.parse(cached));

    const result = await Booking.aggregate([
      {
        $group: {
          _id: null,
          totalBooked: { $sum: "$ticketsBooked" },
          totalCancelled: { $sum: "$ticketsCancelled" }
        }
      },
      {
        $project: {
          _id: 0,
          cancellationRate: {
            $cond: [
              { $eq: [{ $add: ["$totalBooked", "$totalCancelled"] }, 0] },
              0,
              {
                $divide: [
                  "$totalCancelled",
                  { $add: ["$totalBooked", "$totalCancelled"] }
                ]
              }
            ]
          }
        }
      }
    ]);

    const responseData = result[0] || { cancellationRate: 0 };

    await redisClient.setEx(cacheKey, 60, JSON.stringify(responseData));

    res.json(responseData);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET cancellation-rate for a particular event
router.get("/cancellation-rate/:eventId", async (req, res) => {
  try {
    const { eventId } = req.params;

    const cacheKey = `analytics:cancellation-rate:${eventId}`;
    const cached = await redisClient.get(cacheKey);
    if (cached) return res.json(JSON.parse(cached));

    const result = await Booking.aggregate([
      { $match: { event: new mongoose.Types.ObjectId(eventId) } },
      {
        $group: {
          _id: "$event",
          totalBooked: { $sum: "$ticketsBooked" },
          totalCancelled: { $sum: "$ticketsCancelled" }
        }
      },
      {
        $project: {
          _id: 0,
          eventId: "$_id",
          cancellationRate: {
            $cond: [
              { $eq: [{ $add: ["$totalBooked", "$totalCancelled"] }, 0] },
              0,
              {
                $divide: [
                  "$totalCancelled",
                  { $add: ["$totalBooked", "$totalCancelled"] }
                ]
              }
            ]
          }
        }
      }
    ]);

    const responseData = result[0] || { eventId, cancellationRate: 0 };

    await redisClient.setEx(cacheKey, 60, JSON.stringify(responseData));

    res.json(responseData);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET cancellation-rate for each event
router.get("/cancellation-rates", async (req, res) => {
  try {
    
     const cacheKey = "analytics:cancellation-rates:all";
    const cached = await redisClient.get(cacheKey);
    if (cached) return res.json(JSON.parse(cached));

    const result = await Event.aggregate([
      {
        $lookup: {
          from: "bookings",
          localField: "_id",
          foreignField: "event",
          as: "bookings"
        }
      },
      {
        $project: {
          eventId: "$_id",
          title: 1,
          totalBooked: { $sum: "$bookings.ticketsBooked" },
          totalCancelled: { $sum: "$bookings.ticketsCancelled" }
        }
      },
      {
        $project: {
          eventId: 1,
          title: 1,
          totalBooked: 1,
          totalCancelled: 1,
          cancellationRate: {
            $cond: [
              { $eq: [{ $add: ["$totalBooked", "$totalCancelled"] }, 0] },
              null, // 👈 means no bookings
              {
                $divide: [
                  "$totalCancelled",
                  { $add: ["$totalBooked", "$totalCancelled"] }
                ]
              }
            ]
          }
        }
      }
    ]);

    const formatted = result.map(e => ({
      eventId: e.eventId,
      title: e.title,
      cancellationRate: e.cancellationRate === null ? "No Bookings" : e.cancellationRate
    }));

    await redisClient.setEx(cacheKey, 60, JSON.stringify(formatted));

    res.json(formatted);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET booking analytics 
router.get("/daily-bookings/overall", async (req, res) => {
  try {
    const date = req.query.date ? new Date(req.query.date) : new Date();
    
    const start = new Date(date);
    start.setHours(0, 0, 0, 0);

    const end = new Date(date);
    end.setHours(23, 59, 59, 999);

    const cacheKey = `analytics:daily-bookings:overall:${start.toISOString().split("T")[0]}`;
    const cached = await redisClient.get(cacheKey);
    if (cached) return res.json(JSON.parse(cached));
    // Aggregate all BookingHistory entries for the date
    const stats = await BookingHistory.aggregate([
      {
        $match: {
          createdDate: { $gte: start, $lte: end }
        }
      },
      {
        $group: {
          _id: null,
          totalBooked: { $sum: "$ticketsBooked" },
          totalCancelled: { $sum: "$ticketsCancelled" }
        }
      }
    ]);

    const responseData = {
      date: start.toISOString().split("T")[0],
      totalBooked: stats[0]?.totalBooked || 0,
      totalCancelled: stats[0]?.totalCancelled || 0
    };

    await redisClient.setEx(cacheKey, 60, JSON.stringify(responseData));

    res.status(200).json(responseData);
  } catch (err) {
    res.status(500).json({ msg: "Server error", error: err.message });
  }
});

// GET /api/bookings/daily/event-wise?date=2025-09-12
router.get("/daily-bookings/event-wise", async (req, res) => {
  try {
    const date = req.query.date ? new Date(req.query.date) : new Date();
    
    const start = new Date(date);
    start.setHours(0, 0, 0, 0);

    const end = new Date(date);
    end.setHours(23, 59, 59, 999);

    const cacheKey = `analytics:daily-bookings:event-wise:${start.toISOString().split("T")[0]}`;
    const cached = await redisClient.get(cacheKey);
    if (cached) return res.json(JSON.parse(cached));

    // Aggregate BookingHistory grouped by event
    const stats = await BookingHistory.aggregate([
      {
        $match: {
          createdDate: { $gte: start, $lte: end }
        }
      },
      {
        $group: {
          _id: "$event",
          ticketsBooked: { $sum: "$ticketsBooked" },
          ticketsCancelled: { $sum: "$ticketsCancelled" }
        }
      }
    ]);

    // Fetch all events
    const events = await Event.find({}, "_id title");

    // Merge results
    const merged = events.map(event => {
      const found = stats.find(s => s._id.toString() === event._id.toString());
      return {
        eventId: event._id,
        eventTitle: event.title,
        ticketsBooked: found ? found.ticketsBooked : 0,
        ticketsCancelled: found ? found.ticketsCancelled : 0
      };
    });
    const responseData = {
      date: start.toISOString().split("T")[0],
      events: merged
    };
    await redisClient.setEx(cacheKey, 60, JSON.stringify(responseData));

    res.status(200).json(responseData);
  } catch (err) {
    res.status(500).json({ msg: "Server error", error: err.message });
  }
});

// GET daily bookings for a single event
router.get("/daily-bookings/event/:eventId", async (req, res) => {
  try {
    const { eventId } = req.params;
    const date = req.query.date ? new Date(req.query.date) : new Date();

    const start = new Date(date);
    start.setHours(0, 0, 0, 0);

    const end = new Date(date);
    end.setHours(23, 59, 59, 999);

    const cacheKey = `analytics:daily-bookings:event:${eventId}:${start.toISOString().split("T")[0]}`;
    const cached = await redisClient.get(cacheKey);
    if (cached) return res.json(JSON.parse(cached));

    // Aggregate BookingHistory for the specific event & date
    const stats = await BookingHistory.aggregate([
      {
        $match: {
          event: new mongoose.Types.ObjectId(eventId),
          createdDate: { $gte: start, $lte: end }
        }
      },
      {
        $group: {
          _id: "$event",
          ticketsBooked: { $sum: "$ticketsBooked" },
          ticketsCancelled: { $sum: "$ticketsCancelled" }
        }
      },
      {
        $lookup: {
          from: "events",
          localField: "_id",
          foreignField: "_id",
          as: "event"
        }
      },
      { $unwind: "$event" },
      {
        $project: {
          _id: 0,
          eventId: "$event._id",
          eventTitle: "$event.title",
          ticketsBooked: 1,
          ticketsCancelled: 1
        }
      }
    ]);
    let responseData;
    if (stats.length === 0) {
      // Return event info with zero counts if no bookings found
      const event = await Event.findById(eventId).select("title");
      if (!event) {
        return res.status(404).json({ msg: "Event not found" });
      }
      responseData = {
        date: start.toISOString().split("T")[0],
        eventId: event._id,
        eventTitle: event.title,
        ticketsBooked: 0,
        ticketsCancelled: 0
      };
    }
    else {
        responseData = {
            date: start.toISOString().split("T")[0],
            ...stats[0]
        };
        }

    await redisClient.setEx(cacheKey, 60, JSON.stringify(responseData));

    res.status(200).json(responseData);
  } catch (err) {
    res.status(500).json({ msg: "Server error", error: err.message });
  }
});

module.exports = router;