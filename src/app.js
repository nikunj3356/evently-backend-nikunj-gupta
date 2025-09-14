const express = require("express");
const cors = require("cors");
const connectDB = require("./config/db");
const routes = require("./routes");
const { authMiddleware, authorizeRoles } = require("./middleware/authMiddleware");
const analyticsRoutes = require("./routes/adminAnalytics");
const { redisClient, connectRedis } = require("./redisClient.js");
const app = express();

// Middleware
app.use(express.json());
app.use(cors());
// DB connection
connectDB();

// Root health check
app.get("/", (req, res) => {
  res.send("The app is up and running...");
});

// Centralized routes
app.use("/api", routes);

connectRedis();

app.use("/api/analytics", authMiddleware, authorizeRoles("admin"), analyticsRoutes);

module.exports = app;