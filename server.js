const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
require('dotenv').config();

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());
app.use(cors());

// ══════════════════════════════════════════════════════════════
//  MONGODB CONNECTION — with retry logic
// ══════════════════════════════════════════════════════════════
let isConnected = false;

async function connectMongo() {
    if (isConnected) return;
    try {
        await mongoose.connect(process.env.MONGODB_URI, {
            serverSelectionTimeoutMS: 30000,
            connectTimeoutMS: 30000,
            socketTimeoutMS: 30000,
            maxPoolSize: 10,
        });
        isConnected = true;
        console.log('✅ Connected to MongoDB Atlas');
    } catch (err) {
        console.error('❌ MongoDB error:', err.message);
        isConnected = false;
        // Retry after 5 seconds
        setTimeout(connectMongo, 5000);
    }
}

mongoose.connection.on('disconnected', () => {
    console.log('⚠️ MongoDB disconnected — retrying...');
    isConnected = false;
    setTimeout(connectMongo, 3000);
});

mongoose.connection.on('connected', () => {
    isConnected = true;
    console.log('✅ MongoDB connected!');
});

connectMongo();

// ══════════════════════════════════════════════════════════════
//  SCHEMA
// ══════════════════════════════════════════════════════════════
const SensorDataSchema = new mongoose.Schema({
    temperature:   { type: Number, default: null },
    gsr:           { type: Number, default: null },
    heart_bpm:     { type: Number, default: null },
    spo2:          { type: Number, default: null },
    bno055: {
        x:         { type: Number, default: 0 },
        y:         { type: Number, default: 0 },
        z:         { type: Number, default: 0 },
        enabled:   { type: Boolean, default: false }
    },
    mpu6050: {
        ax:        { type: Number, default: 0 },
        ay:        { type: Number, default: 0 },
        az:        { type: Number, default: 0 },
        gx:        { type: Number, default: 0 },
        gy:        { type: Number, default: 0 },
        gz:        { type: Number, default: 0 },
        enabled:   { type: Boolean, default: false }
    },
    radar: {
        distance_m: { type: Number, default: 0 },
        gesture:    { type: Boolean, default: false }
    },
    ml_alert:      { type: String, enum: ['NORMAL','WARNING','DANGER'], default: 'NORMAL' },
    ml_confidence: { type: Number, default: 0 },
    timestamp:     { type: Date, default: Date.now },
    source:        { type: String, default: 'esp32' },
    pcb:           { type: Number, default: null }
});

const SensorData = mongoose.model('SensorData', SensorDataSchema);

// ══════════════════════════════════════════════════════════════
//  MIDDLEWARE — check mongo before db operations
// ══════════════════════════════════════════════════════════════
function checkMongo(req, res, next) {
    if (!isConnected) {
        return res.status(503).json({
            status: 'error',
            message: 'MongoDB not connected yet — please wait 10 seconds and try again'
        });
    }
    next();
}

// ══════════════════════════════════════════════════════════════
//  ROOT
// ══════════════════════════════════════════════════════════════
app.get('/', (req, res) => {
    res.json({
        name: 'FYP Health Monitor — Cloud API',
        status: 'online',
        mongodb: isConnected ? 'connected' : 'connecting...',
        endpoints: {
            'POST /upload':  'ESP32 sends sensor data here',
            'GET  /latest':  'Most recent reading',
            'GET  /data':    'Last 100 readings',
            'GET  /history': 'All readings',
            'GET  /health':  'Server health check',
            'GET  /export':  'Download as CSV',
        }
    });
});

// ══════════════════════════════════════════════════════════════
//  POST /upload — ESP32 sends data here
// ══════════════════════════════════════════════════════════════
app.post('/upload', checkMongo, async (req, res) => {
    try {
        const data = req.body;
        if (!data || Object.keys(data).length === 0)
            return res.status(400).json({ status: 'error', message: 'No data received' });

        const entry = new SensorData({
            temperature:   data.temperature   || null,
            gsr:           data.gsr           || null,
            heart_bpm:     data.heart_bpm     || null,
            spo2:          data.spo2          || null,
            bno055:        data.bno055        || {},
            mpu6050:       data.mpu6050       || {},
            radar:         data.radar         || {},
            ml_alert:      data.ml_alert      || 'NORMAL',
            ml_confidence: data.ml_confidence || 0,
            source:        data.source        || 'esp32',
            pcb:           data.pcb           || null,
            userId:        data.userId        || null,
            userName:      data.userName      || null,
        });

        await entry.save();
        console.log(`📡 Saved: Temp=${data.temperature}°C | HR=${data.heart_bpm} | GSR=${data.gsr} | Alert=${data.ml_alert || 'NORMAL'}`);
        res.json({ status: 'ok', saved: true, id: entry._id });

    } catch (err) {
        console.error('Upload error:', err.message);
        res.status(500).json({ status: 'error', message: err.message });
    }
});

// ══════════════════════════════════════════════════════════════
//  GET /latest
// ══════════════════════════════════════════════════════════════
app.get('/latest', checkMongo, async (req, res) => {
    try {
        const data = await SensorData.findOne().sort({ timestamp: -1 });
        if (!data) return res.status(204).json({ message: 'No data yet' });
        res.json(data);
    } catch (err) {
        res.status(500).json({ status: 'error', message: err.message });
    }
});

// ══════════════════════════════════════════════════════════════
//  GET /data — last 100 readings
// ══════════════════════════════════════════════════════════════
app.get('/data', checkMongo, async (req, res) => {
    try {
        const limit = parseInt(req.query.limit) || 100;
        const data  = await SensorData.find().sort({ timestamp: -1 }).limit(limit);
        res.json({ total: data.length, data });
    } catch (err) {
        res.status(500).json({ status: 'error', message: err.message });
    }
});

// ══════════════════════════════════════════════════════════════
//  GET /history
// ══════════════════════════════════════════════════════════════
app.get('/history', checkMongo, async (req, res) => {
    try {
        const limit  = parseInt(req.query.limit) || 1000;
        const alert  = req.query.alert;
        const filter = alert ? { ml_alert: alert.toUpperCase() } : {};
        const data   = await SensorData.find(filter).sort({ timestamp: -1 }).limit(limit);
        res.json({ total: data.length, data });
    } catch (err) {
        res.status(500).json({ status: 'error', message: err.message });
    }
});

// ══════════════════════════════════════════════════════════════
//  GET /health
// ══════════════════════════════════════════════════════════════
app.get('/health', async (req, res) => {
    // Health works even if mongo is connecting
    try {
        let count = 0, latest = null, dangers = 0, warnings = 0;
        if (isConnected) {
            count    = await SensorData.countDocuments();
            latest   = await SensorData.findOne().sort({ timestamp: -1 });
            dangers  = await SensorData.countDocuments({ ml_alert: 'DANGER' });
            warnings = await SensorData.countDocuments({ ml_alert: 'WARNING' });
        }
        res.json({
            status:         'ok',
            mongodb:        isConnected ? 'connected' : 'connecting...',
            uptime_seconds: Math.floor(process.uptime()),
            total_readings: count,
            danger_alerts:  dangers,
            warning_alerts: warnings,
            last_upload:    latest ? latest.timestamp : null,
        });
    } catch (err) {
        res.json({
            status:  'ok',
            mongodb: 'connecting...',
            uptime_seconds: Math.floor(process.uptime()),
            error:   err.message
        });
    }
});

// ══════════════════════════════════════════════════════════════
//  GET /export — download as CSV
// ══════════════════════════════════════════════════════════════
app.get('/export', checkMongo, async (req, res) => {
    try {
        const data = await SensorData.find().sort({ timestamp: 1 });
        if (data.length === 0) return res.status(404).json({ error: 'No data to export' });

        const headers = ['timestamp','temperature','gsr','heart_bpm','spo2',
                         'bno055_x','bno055_y','bno055_z',
                         'mpu6050_ax','mpu6050_ay','mpu6050_az',
                         'radar_distance','ml_alert','ml_confidence','source'];
        const csv = [
            headers.join(','),
            ...data.map(row => [
                row.timestamp?.toISOString() || '',
                row.temperature || '',
                row.gsr || '',
                row.heart_bpm || '',
                row.spo2 || '',
                row.bno055?.x || 0,
                row.bno055?.y || 0,
                row.bno055?.z || 0,
                row.mpu6050?.ax || 0,
                row.mpu6050?.ay || 0,
                row.mpu6050?.az || 0,
                row.radar?.distance_m || 0,
                row.ml_alert || 'NORMAL',
                row.ml_confidence || 0,
                row.source || 'esp32'
            ].join(','))
        ].join('\n');

        res.setHeader('Content-Type', 'text/csv');
        res.setHeader('Content-Disposition', 'attachment; filename="fyp_sensor_data.csv"');
        res.send(csv);
    } catch (err) {
        res.status(500).json({ status: 'error', message: err.message });
    }
});

// ══════════════════════════════════════════════════════════════
//  DELETE /clear
// ══════════════════════════════════════════════════════════════
app.delete('/clear', checkMongo, async (req, res) => {
    try {
        await SensorData.deleteMany({});
        res.json({ success: true, message: 'All data cleared' });
    } catch (err) {
        res.status(500).json({ status: 'error', message: err.message });
    }
});

// ══════════════════════════════════════════════════════════════
//  START
// ══════════════════════════════════════════════════════════════
app.listen(PORT, () => {
    console.log('');
    console.log('╔══════════════════════════════════════════════╗');
    console.log('║   FYP Health Monitor — Render Cloud API      ║');
    console.log('╠══════════════════════════════════════════════╣');
    console.log(`║  🌐  Port: ${PORT}                               ║`);
    console.log('║  📡  POST /upload   ← ESP32 sends here       ║');
    console.log('║  📊  GET  /latest   ← Dashboard reads here   ║');
    console.log('║  💾  GET  /history  ← All MongoDB data       ║');
    console.log('║  📥  GET  /export   ← Download CSV           ║');
    console.log('║  ❤️   GET  /health   ← Check status           ║');
    console.log('╚══════════════════════════════════════════════╝');
    console.log('');
});
