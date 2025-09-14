const mongoose = require("mongoose");
const Event = require("./src/models/Event"); // adjust path

(async () => {
  try {
    await mongoose.connect("mongodb+srv://nikunjgu18_db_user:pm74m2qGvKHrXgES@cluster0.sbn4qsz.mongodb.net/Evently");

    const indexes = await Event.collection.indexes();
    console.log("Indexes on User collection:", indexes);

    await mongoose.disconnect();
  } catch (err) {
    console.error(err);
  }
})();