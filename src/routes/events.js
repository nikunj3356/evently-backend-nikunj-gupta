const express = require("express");
const Event = require("../models/Event");
const { authMiddleware, authorizeRoles } = require("../middleware/authMiddleware");
const { redisClient } = require("../redisClient.js");
const router = express.Router();

// Create event (Admin only)
router.post("/", authMiddleware, authorizeRoles("admin"), async (req, res) => {
  try {
    const { title, description, date, location, capacity } = req.body;

    const event = new Event({
      title,
      description,
      date,
      location,
      capacity,
      createdBy: req.user.id,
    });

    await event.save();
    await redisClient.del(`events:list:admin`);
    await redisClient.del(`events:list:user`);
    await redisClient.del("analytics:total-bookings");
    await redisClient.del("analytics:cancellation-rate:global");
    await redisClient.del("analytics:cancellation-rates:all");

    // Daily stats for this date
    const todayKey = new Date().toISOString().split("T")[0];
    await redisClient.del(`analytics:daily-bookings:overall:${todayKey}`);
    await redisClient.del(`analytics:daily-bookings:event-wise:${todayKey}`);

    res.status(201).json(event);
  } catch (err) {
    console.log(err);
    res.status(500).json({ msg: "Server error" });
  }
});

// Get all events (Users + Admin)
router.get("/", authMiddleware, async (req, res) => {
  try {
    const cacheKey = `events:list:${req.user.role}`;
    const cached = await redisClient.get(cacheKey);
    if (cached) {
      return res.json(JSON.parse(cached));
    }
    let events;

    if (req.user.role === "admin") {
      // Admin sees full details
      events = await Event.find()
        .populate("createdBy", "name email role")
        .select("title description date location capacity bookedSeats waitlist createdBy")
        .sort({ date: 1 });
    } else {
      // Normal users see event details + available seats
      const today = new Date();
      today.setHours(0, 0, 0, 0); // start of the day
      events = await Event.find({ date: { $gte: today } })
        .select("title description date location capacity bookedSeats")
        .sort({ date: 1 });

      // Calculate available seats dynamically
      events = events.map(event => ({
        title: event.title,
        description: event.description,
        date: event.date,
        location: event.location,
        capacity: event.capacity,
        bookedSeats: event.bookedSeats,
        availableSeats: event.capacity - event.bookedSeats
      }));
    }

    await redisClient.setEx(cacheKey, 60, JSON.stringify(events));
    res.json(events);
  } catch (err) {
    console.log(err);
    res.status(500).json({ msg: "Server error" });
  }
});

// Update event (Admin only)
router.put("/:id", authMiddleware, authorizeRoles("admin"), async (req, res) => {
  try {
    const updatedEvent = await Event.findByIdAndUpdate(
      req.params.id,
      req.body,
      { new: true }
    );
    await redisClient.del(`events:list:admin`);
    await redisClient.del(`events:list:user`);
    await redisClient.del(`event:${req.params.id}:admin`);
    await redisClient.del(`event:${req.params.id}:user`);

    await redisClient.del("analytics:total-bookings");
    await redisClient.del("analytics:cancellation-rate:global");
    await redisClient.del("analytics:cancellation-rates:all");

    // Daily stats for this date
    const todayKey = new Date().toISOString().split("T")[0];
    await redisClient.del(`analytics:daily-bookings:overall:${todayKey}`);
    await redisClient.del(`analytics:daily-bookings:event-wise:${todayKey}`);

    res.json(updatedEvent);
  } catch (err) {
    res.status(500).json({ msg: "Server error" });
  }
});

// Delete event (Admin only)
router.delete("/:id", authMiddleware, authorizeRoles("admin"), async (req, res) => {
  try {
    await Event.findByIdAndDelete(req.params.id);

    await redisClient.del(`events:list:admin`);
    await redisClient.del(`events:list:user`);
    await redisClient.del(`event:${req.params.id}:admin`);
    await redisClient.del(`event:${req.params.id}:user`);

    await redisClient.del("analytics:total-bookings");
    await redisClient.del("analytics:cancellation-rate:global");
    await redisClient.del("analytics:cancellation-rates:all");

    // Daily stats for this date
    const todayKey = new Date().toISOString().split("T")[0];
    await redisClient.del(`analytics:daily-bookings:overall:${todayKey}`);
    await redisClient.del(`analytics:daily-bookings:event-wise:${todayKey}`);
    
    res.json({ msg: "Event deleted" });
  } catch (err) {
    res.status(500).json({ msg: "Server error" });
  }
});

module.exports = router;
