const express = require("express");
const router = express.Router();

// Import route files
const eventsRoutes = require("./events");
const bookingsRoutes = require("./bookings");
const authRoutes = require("./auth");

// Mount routes
router.use("/events", eventsRoutes);
router.use("/bookings", bookingsRoutes);
router.use("/auth", authRoutes);

module.exports = router;