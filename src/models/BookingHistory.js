// models/BookingHistory.js
const mongoose = require("mongoose");

const bookingHistory = new mongoose.Schema({
  event: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "Event",
    required: true
  },
  ticketsBooked: {
    type: Number,
    default: 0
  },
  ticketsCancelled: {
    type: Number,
    default: 0
  },
  createdDate: {
    type: Date,
    required: true
  }
});

module.exports = mongoose.model("BookingHistory", bookingHistory);