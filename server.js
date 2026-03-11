const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
require('dotenv').config();

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());
app.use(cors());

// ══════════════════════════════════════════════════════════════
//  MONGODB CONNECTION
// ══════════════════════════════════════════════════════════════
mongoose.connect(process.env.MONGODB_URI)
    .then(() => console.log('✅ Connected to MongoDB Atlas'))
    .catch(err => console.error('❌ MongoDB error:', err));

// ══════════════════════════════════════════════════════════════
//  SCHEMA — all your sensors
// ══════════════════════════════════════════════════════════════
const SensorDataSchema = new mongoose.Schema({
    // TMP117
    temperature:  { type: Number, default: null },

    // GSR
    gsr:          { type: Number, default: null },

    // MAX30102
    heart_bpm:    { type: Number, default: null },
    spo2:         { type: Number, default: null },

    // BNO055 Orientation
    bno055: {
        x:        { type: Number, default: 0 },
        y:        { type: Number, default: 0 },
        z:        { type: Number, default: 0 },
        enabled:  { type: Boolean, default: false }
    },

    // MPU6050 Acceleration + Gyro
    mpu6050: {
        ax:       { type: Number, default: 0 },
        ay:       { type: Number, default: 0 },
        az:       { type: Number, default: 0 },
        gx:       { type: Number, default: 0 },
        gy:       { type: Number, default: 0 },
        gz:       { type: Number, default: 0 },
        enabled:  { type: Boolean, default: false }
    },

    // RD-03E Radar
    radar: {
        distance_m: { type: Number, default: 0 },
        gesture:    { type: Boolean, default: false }
    },

    // ML Alert (added by your local server)
    ml_alert:     { type: String, enum: ['NORMAL', 'WARNING', 'DANGER'], default: 'NORMAL' },
    ml_confidence:{ type: Number, default: 0 },

    // Metadata
    timestamp:    { type: Date, default: Date.now },
    source:       { type: String, default: 'esp32' }
});

const SensorData = mongoose.model('SensorData', SensorDataSchema);

// ══════════════════════════════════════════════════════════════
//  ROOT
// ══════════════════════════════════════════════════════════════
app.get('/', (req, res) => {
    res.json({
        name:      'FYP Health Monitor — Cloud API',
        status:    'online',
        endpoints: {
            'POST /upload':        'ESP32 sends all sensor data here',
            'GET  /latest':        'Most recent reading',
            'GET  /data':          'Last 100 readings',
            'GET  /history':       'All readings (with ?limit=N)',
            'GET  /health':        'Server health check',
            'GET  /export':        'Download as CSV',
            'DELETE /clear':       'Clear all data (careful!)',
        }
    });
});

// ══════════════════════════════════════════════════════════════
//  POST /upload — ESP32 sends data here every 5s
// ══════════════════════════════════════════════════════════════
app.post('/upload', async (req, res) => {
    try {
        const data = req.body;

        if (!data || Object.keys(data).length === 0) {
            return res.status(400).json({ status: 'error', message: 'No data received' });
        }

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
            timestamp:     new Date()
        });

        await entry.save();

        console.log(`📡 [${entry.timestamp.toISOString()}] Saved: Temp=${data.temperature}°C | HR=${data.heart_bpm} BPM | GSR=${data.gsr} | Alert=${data.ml_alert || 'NORMAL'}`);

        res.json({ status: 'ok', saved: true, id: entry._id });

    } catch (error) {
        console.error('Upload error:', error.message);
        res.status(500).json({ status: 'error', message: error.message });
    }
});

// ══════════════════════════════════════════════════════════════
//  GET /latest — most recent reading
// ══════════════════════════════════════════════════════════════
app.get('/latest', async (req, res) => {
    try {
        const data = await SensorData.findOne().sort({ timestamp: -1 });
        if (!data) return res.status(204).json({ message: 'No data yet' });
        res.json(data);
    } catch (error) {
        res.status(500).json({ status: 'error', message: error.message });
    }
});

// ══════════════════════════════════════════════════════════════
//  GET /data — last N readings (default 100)
// ══════════════════════════════════════════════════════════════
app.get('/data', async (req, res) => {
    try {
        const limit = parseInt(req.query.limit) || 100;
        const data = await SensorData.find()
            .sort({ timestamp: -1 })
            .limit(limit);
        res.json({ total: data.length, data });
    } catch (error) {
        res.status(500).json({ status: 'error', message: error.message });
    }
});

// ══════════════════════════════════════════════════════════════
//  GET /history — all readings with optional filters
// ══════════════════════════════════════════════════════════════
app.get('/history', async (req, res) => {
    try {
        const limit  = parseInt(req.query.limit)  || 1000;
        const alert  = req.query.alert; // filter by ml_alert e.g. ?alert=DANGER
        const filter = alert ? { ml_alert: alert.toUpperCase() } : {};

        const data = await SensorData.find(filter)
            .sort({ timestamp: -1 })
            .limit(limit);

        res.json({ total: data.length, data });
    } catch (error) {
        res.status(500).json({ status: 'error', message: error.message });
    }
});

// ══════════════════════════════════════════════════════════════
//  GET /export — download all data as CSV
// ══════════════════════════════════════════════════════════════
app.get('/export', async (req, res) => {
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

    } catch (error) {
        res.status(500).json({ status: 'error', message: error.message });
    }
});

// ══════════════════════════════════════════════════════════════
//  GET /health
// ══════════════════════════════════════════════════════════════
app.get('/health', async (req, res) => {
    try {
        const count   = await SensorData.countDocuments();
        const latest  = await SensorData.findOne().sort({ timestamp: -1 });
        const dangers = await SensorData.countDocuments({ ml_alert: 'DANGER' });
        const warnings= await SensorData.countDocuments({ ml_alert: 'WARNING' });

        res.json({
            status:          'ok',
            mongodb:         mongoose.connection.readyState === 1 ? 'connected' : 'disconnected',
            uptime_seconds:  Math.floor(process.uptime()),
            total_readings:  count,
            danger_alerts:   dangers,
            warning_alerts:  warnings,
            last_upload:     latest ? latest.timestamp : null,
        });
    } catch (error) {
        res.status(500).json({ status: 'error', message: error.message });
    }
});

// ══════════════════════════════════════════════════════════════
//  DELETE /clear — wipe all data
// ══════════════════════════════════════════════════════════════
app.delete('/clear', async (req, res) => {
    try {
        await SensorData.deleteMany({});
        res.json({ success: true, message: 'All data cleared from MongoDB' });
    } catch (error) {
        res.status(500).json({ status: 'error', message: error.message });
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
