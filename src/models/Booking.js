// models/Booking.js
const mongoose = require("mongoose");

const bookingSchema = new mongoose.Schema({
  user: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "User",
    required: true,
  },
  event: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "Event",
    required: true,
  },
  ticketsBooked: {
    type: Number,
    required: true,
    min: 0,
  },
  ticketsCancelled: {
    type: Number, 
    default: 0 
  }, 
  status: {
    type: String,
    enum: ["confirmed", "waitlisted", "cancelled"],
    default: "confirmed",
  },
  bookedAt: {
    type: Date,
    default: Date.now,
  },
});

module.exports = mongoose.model("Booking", bookingSchema);
