// server.js
const express = require('express');
const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json()); // parse JSON

// Temporary in-memory storage
let sensorData = [];

// Endpoint ESP32 will POST to
app.post('/upload', (req, res) => {
    const data = req.body;
    console.log('Received:', data);

    // Add timestamp
    sensorData.push({...data, timestamp: new Date()});
    res.json({status: 'ok'});
});

// Endpoint for dashboard / clients to GET data
app.get('/data', (req, res) => {
    res.json(sensorData);
});

app.listen(PORT, () => console.log(`Server running on port ${PORT}`));
