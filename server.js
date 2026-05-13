const express = require('express');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const path = require('path');
const fs = require('fs');
const https = require('https');

const app = express();
const PORT = 3000;

app.use(cors());
app.use(express.json());
app.use(express.static(__dirname));

// ══════════════════════════════════════════════════════════════
//  YOUR RENDER CLOUD URL — Updated!
// ══════════════════════════════════════════════════════════════
const CLOUD_URL = 'https://final-year-6.onrender.com';

// ══════════════════════════════════════════════════════════════
//  USER AUTH
// ══════════════════════════════════════════════════════════════
const USERS_FILE = path.join(__dirname, 'users.json');

function initializeUsersFile() {
    if (!fs.existsSync(USERS_FILE)) {
        const defaultUsers = [{
            id: 1,
            email: 'admin@sensordash.com',
            password: '$2a$10$N9qo8uLOickgx2ZMRZoMy.Mrq3J1Z1z5zXZJ9d7Y4W4tS0JQK4W6a',
            name: 'Admin User',
            role: 'admin',
            createdAt: new Date().toISOString(),
            lastLogin: null
        }];
        fs.writeFileSync(USERS_FILE, JSON.stringify(defaultUsers, null, 2));
        console.log('✅ Created users.json');
    }
}

function readUsers() {
    try {
        if (!fs.existsSync(USERS_FILE)) return [];
        return JSON.parse(fs.readFileSync(USERS_FILE, 'utf8'));
    } catch (e) { return []; }
}

function writeUsers(users) {
    try { fs.writeFileSync(USERS_FILE, JSON.stringify(users, null, 2)); return true; }
    catch (e) { return false; }
}

initializeUsersFile();

// ══════════════════════════════════════════════════════════════
//  CSV FALLBACK
// ══════════════════════════════════════════════════════════════
function loadCSV(filename) {
    const filePath = path.join(__dirname, filename);
    if (!fs.existsSync(filePath)) {
        console.warn(`⚠️  CSV not found: ${filename}`);
        return null;
    }
    const lines = fs.readFileSync(filePath, 'utf8')
        .split('\n').map(l => l.trim()).filter(l => l.length > 0);
    const headers = lines[0].split(',').map(h => h.trim());
    const rows = lines.slice(1).map(line => {
        const vals = line.split(',');
        const obj = {};
        headers.forEach((h, i) => { obj[h] = isNaN(vals[i]) ? vals[i] : parseFloat(vals[i]); });
        return obj;
    });
    console.log(`✅ CSV loaded: ${filename} (${rows.length} rows)`);
    return rows;
}

const tmpData = loadCSV('TMP117_dataset.csv');
const gsrData = loadCSV('gsr_sensor_dataset.csv');
const maxData = loadCSV('MAX30102.csv');
const imuData = loadCSV('IMU_Data_1_No_Mag_.csv');

let csvRowIndex = 0;
const CSV_TOTAL = Math.max(
    tmpData ? tmpData.length : 0,
    gsrData ? gsrData.length : 0,
    imuData ? imuData.length : 0,
    500
);

setInterval(() => {
    csvRowIndex = (csvRowIndex + 1) % CSV_TOTAL;
}, 3000);

function getCSVReading() {
    const idx = csvRowIndex;
    let temperature = 36.7, gsr = 0.6, spo2 = 87.5, heart_bpm = 75;
    let bno055  = { x: 0, y: 0, z: 0 };
    let mpu6050 = { ax: 0, ay: 0, az: 9.8 };

    if (tmpData) temperature = tmpData[idx % tmpData.length]['temperature_C'] || 36.7;
    if (gsrData) gsr         = gsrData[idx % gsrData.length]['gsr_microsiemens'] || 0.6;

    if (maxData) {
        const row  = maxData[idx % maxData.length];
        const keys = Object.keys(row);
        spo2       = parseFloat(row[keys[10]]) || 87.5;
        const accMag = Math.sqrt(
            Math.pow(parseFloat(row[keys[0]]) || 0, 2) +
            Math.pow(parseFloat(row[keys[1]]) || 0, 2) +
            Math.pow(parseFloat(row[keys[2]]) || 0, 2)
        );
        heart_bpm = Math.min(Math.max(Math.round(65 + accMag * 8), 55), 130);
    }

    if (imuData) {
        const row = imuData[idx % imuData.length];
        bno055  = { x: row['Euler_x'] || 0, y: row['Euler_y'] || 0, z: row['Euler_z'] || 0 };
        mpu6050 = { ax: row['Acc_x']  || 0, ay: row['Acc_y']  || 0, az: row['Acc_z']  || 9.8 };
    }

    return { temperature, gsr, spo2, heart_bpm, bno055, mpu6050, source: 'csv' };
}

// ══════════════════════════════════════════════════════════════
//  FETCH FROM RENDER CLOUD
// ══════════════════════════════════════════════════════════════
let latestCloudData = null;
let cloudDataAge    = null;
let cloudOnline     = false;

function fetchFromCloud() {
    const req = https.get(`${CLOUD_URL}/latest`, { timeout: 5000 }, (res) => {
        let body = '';
        res.on('data', chunk => body += chunk);
        res.on('end', () => {
            try {
                if (res.statusCode === 204) { cloudOnline = true; return; }
                const data = JSON.parse(body);
                if (data && data.temperature !== undefined) {
                    latestCloudData = data;
                    cloudDataAge    = Date.now();
                    cloudOnline     = true;
                    console.log(`☁️  Cloud: Temp=${data.temperature}°C | HR=${data.heart_bpm} | GSR=${data.gsr}`);
                }
            } catch (e) { cloudOnline = false; }
        });
    });
    req.on('error', () => { cloudOnline = false; });
    req.on('timeout', () => { req.destroy(); cloudOnline = false; });
}

setInterval(fetchFromCloud, 5000);
fetchFromCloud();

// ══════════════════════════════════════════════════════════════
//  SMART DATA — Priority: ESP32 > Cloud > CSV
// ══════════════════════════════════════════════════════════════
let latestESP32Data = null;
let esp32DataAge    = null;

function getBestData() {
    if (latestESP32Data && esp32DataAge && (Date.now() - esp32DataAge) < 10000)
        return { ...latestESP32Data, source: 'esp32_live' };
    if (latestCloudData && cloudDataAge && (Date.now() - cloudDataAge) < 15000)
        return { ...latestCloudData, source: 'cloud' };
    return getCSVReading();
}

// ══════════════════════════════════════════════════════════════
//  FORWARD TO RENDER CLOUD
// ══════════════════════════════════════════════════════════════
function forwardToCloud(data) {
    try {
        const body    = JSON.stringify(data);
        const urlObj  = new URL(`${CLOUD_URL}/upload`);
        const options = {
            hostname: urlObj.hostname,
            path:     urlObj.pathname,
            method:   'POST',
            headers:  { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
            timeout:  5000
        };
        const req = https.request(options, (res) => {
            console.log(`☁️  Forwarded to cloud: ${res.statusCode}`);
        });
        req.on('error', (e) => console.warn('Cloud forward error:', e.message));
        req.write(body);
        req.end();
    } catch (e) { console.warn('Could not forward to cloud:', e.message); }
}

// ══════════════════════════════════════════════════════════════
//  API ENDPOINTS
// ══════════════════════════════════════════════════════════════
app.get('/api/sensors', (req, res) => {
    const data = getBestData();
    res.json({ ...data, timestamp: new Date().toISOString() });
});

app.post('/api/sensors', (req, res) => {
    console.log('📡 ESP32 direct:', JSON.stringify(req.body).substring(0, 80));
    latestESP32Data = req.body;
    esp32DataAge    = Date.now();
    forwardToCloud(req.body);
    res.json({ success: true, message: 'Data received' });
});

app.get('/api/health', (req, res) => {
    res.json({
        status:      'ok',
        cloud:       cloudOnline ? 'online' : 'offline',
        cloud_url:   CLOUD_URL,
        data_source: getBestData().source,
        csv_loaded: {
            TMP117:   tmpData ? tmpData.length + ' rows' : 'not found',
            GSR:      gsrData ? gsrData.length + ' rows' : 'not found',
            MAX30102: maxData ? maxData.length + ' rows' : 'not found',
            IMU:      imuData ? imuData.length + ' rows' : 'not found',
        }
    });
});

app.get('/api/history', (req, res) => {
    const req2 = https.get(`${CLOUD_URL}/history?limit=100`, { timeout: 8000 }, (r) => {
        let body = '';
        r.on('data', chunk => body += chunk);
        r.on('end', () => {
            try { res.json(JSON.parse(body)); }
            catch (e) { res.status(500).json({ error: 'Could not fetch history' }); }
        });
    });
    req2.on('error', () => res.status(500).json({ error: 'Cloud unavailable' }));
});

app.get('/api/check-email/:email', (req, res) => {
    const email = req.params.email.toLowerCase();
    res.json({ exists: readUsers().some(u => u.email.toLowerCase() === email) });
});

app.post('/api/register', async (req, res) => {
    try {
        const { name, email, password, age, gender, occupation } = req.body;
        if (!name || !email || !password)
            return res.status(400).json({ success: false, error: 'All fields required' });
        if (password.length < 6)
            return res.status(400).json({ success: false, error: 'Password min 6 chars' });
        const users = readUsers();
        if (users.some(u => u.email.toLowerCase() === email.toLowerCase()))
            return res.status(400).json({ success: false, error: 'Email already registered' });
        const hash = await bcrypt.hash(password, await bcrypt.genSalt(10));
        const newUser = {
            id: users.length > 0 ? Math.max(...users.map(u => u.id)) + 1 : 1,
            email: email.toLowerCase(), password: hash, name: name.trim(),
            age: age||null, gender: gender||null, occupation: occupation||null,
            role: 'user', createdAt: new Date().toISOString(), lastLogin: null
        };
        users.push(newUser);
        writeUsers(users);
        res.json({ success: true, user: { id: newUser.id, name: newUser.name, email: newUser.email, role: newUser.role, age: newUser.age||null, gender: newUser.gender||null, occupation: newUser.occupation||null, createdAt: newUser.createdAt||null } });
    } catch (e) { res.status(500).json({ success: false, error: 'Server error' }); }
});

app.post('/api/login', async (req, res) => {
    try {
        const { email, password } = req.body;
        if (!email || !password)
            return res.status(400).json({ success: false, error: 'Email and password required' });
        const users = readUsers();
        const user  = users.find(u => u.email.toLowerCase() === email.toLowerCase());
        if (!user || !await bcrypt.compare(password, user.password))
            return res.status(401).json({ success: false, error: 'Invalid email or password' });
        user.lastLogin = new Date().toISOString();
        writeUsers(users);
        console.log(`✅ Login: ${email}`);
        res.json({ success: true, user: { id: user.id, email: user.email, name: user.name, role: user.role, age: user.age||null, gender: user.gender||null, occupation: user.occupation||null, createdAt: user.createdAt||null, lastLogin: user.lastLogin||null } });
    } catch (e) { res.status(500).json({ success: false, error: 'Server error' }); }
});


// ══════════════════════════════════════════════════════════════
//  USER-SPECIFIC HISTORY (per user readings)
// ══════════════════════════════════════════════════════════════
app.get('/api/my-history', async (req, res) => {
    const userId = req.query.userId;
    const limit  = parseInt(req.query.limit) || 100;
    try {
        const https2 = require('https');
        const url = userId
            ? `${CLOUD_URL}/history?limit=${limit}&userId=${userId}`
            : `${CLOUD_URL}/history?limit=${limit}`;
        const req2 = https2.get(url, { timeout: 8000 }, (r) => {
            let body = '';
            r.on('data', chunk => body += chunk);
            r.on('end', () => {
                try { res.json(JSON.parse(body)); }
                catch (e) { res.status(500).json({ error: 'Parse error' }); }
            });
        });
        req2.on('error', () => res.status(500).json({ error: 'Cloud unavailable' }));
    } catch (e) { res.status(500).json({ error: 'Server error' }); }
});

// ══════════════════════════════════════════════════════════════
//  HTML ROUTES
// ══════════════════════════════════════════════════════════════
app.get('/',               (req, res) => res.sendFile(path.join(__dirname, 'Login.html')));
app.get('/login.html',     (req, res) => res.sendFile(path.join(__dirname, 'Login.html')));
app.get('/Login.html',     (req, res) => res.sendFile(path.join(__dirname, 'Login.html')));
app.get('/signup.html',    (req, res) => res.sendFile(path.join(__dirname, 'Signup.html')));
app.get('/Signup.html',    (req, res) => res.sendFile(path.join(__dirname, 'Signup.html')));
app.get('/dashboard.html', (req, res) => res.sendFile(path.join(__dirname, 'Dashboard.html')));
app.get('/Dashboard.html', (req, res) => res.sendFile(path.join(__dirname, 'Dashboard.html')));
app.get('/data.html',      (req, res) => res.sendFile(path.join(__dirname, 'data.html')));
app.get('/Data.html',      (req, res) => res.sendFile(path.join(__dirname, 'data.html')));
app.get('/graphs.html',    (req, res) => res.sendFile(path.join(__dirname, 'graphs.html')));
app.get('/profile.html',   (req, res) => res.sendFile(path.join(__dirname, 'profile.html')));
app.get('/settings.html',  (req, res) => res.sendFile(path.join(__dirname, 'settings.html')));

// ══════════════════════════════════════════════════════════════
//  START
// ══════════════════════════════════════════════════════════════
app.listen(PORT, () => {
    console.log('');
    console.log('╔══════════════════════════════════════════════════════╗');
    console.log('║         FYP Health Monitor — Local Server            ║');
    console.log('╠══════════════════════════════════════════════════════╣');
    console.log(`║  🌐  Dashboard: http://localhost:${PORT}/Dashboard.html  ║`);
    console.log(`║  ☁️   Cloud:     ${CLOUD_URL}      ║`);
    console.log('╠══════════════════════════════════════════════════════╣');
    console.log('║  Data priority:                                      ║');
    console.log('║  1. ESP32 direct  →  POST /api/sensors               ║');
    console.log('║  2. Render cloud  →  auto fetched every 5s           ║');
    console.log('║  3. CSV files     →  fallback demo mode              ║');
    console.log('╠══════════════════════════════════════════════════════╣');
    console.log('║  Login: admin@sensordash.com  /  admin123            ║');
    console.log('╚══════════════════════════════════════════════════════╝');
    console.log('');
});
