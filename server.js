const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
require('dotenv').config();

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());
app.use(cors()); // Allow Arduino/dashboard to connect

// Connect to MongoDB
mongoose.connect(process.env.MONGODB_URI)
  .then(() => console.log('✅ Connected to MongoDB'))
  .catch(err => console.error('❌ MongoDB connection error:', err));

// Define schema for sensor data
const SensorDataSchema = new mongoose.Schema({
  temperature: Number,
  humidity: Number,
  // Add other sensor fields your Arduino sends
  timestamp: { type: Date, default: Date.now }
});

const SensorData = mongoose.model('SensorData', SensorDataSchema);

// Endpoint ESP32/Arduino will POST to
app.post('/upload', async (req, res) => {
  try {
    const data = req.body;
    console.log('Received:', data);

    // Save to MongoDB
    const newData = new SensorData(data);
    await newData.save();
    
    res.json({ status: 'ok', saved: true });
  } catch (error) {
    console.error('Error saving data:', error);
    res.status(500).json({ status: 'error', message: error.message });
  }
});

// Endpoint for dashboard/clients to GET data
app.get('/data', async (req, res) => {
  try {
    // Get last 100 readings, newest first
    const data = await SensorData.find()
      .sort({ timestamp: -1 })
      .limit(100);
    res.json(data);
  } catch (error) {
    res.status(500).json({ status: 'error', message: error.message });
  }
});

// Optional: Get latest reading only
app.get('/data/latest', async (req, res) => {
  try {
    const latest = await SensorData.findOne().sort({ timestamp: -1 });
    res.json(latest);
  } catch (error) {
    res.status(500).json({ status: 'error', message: error.message });
  }
});

app.listen(PORT, () => console.log(`🚀 Server running on port ${PORT}`));
