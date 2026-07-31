const express = require('express');
const admin = require('firebase-admin');
const cors = require('cors');

// --- LOAD SERVICE ACCOUNT (WORKS LOCALLY AND ON RENDER) ---
let serviceAccount;
if (process.env.FIREBASE_SERVICE_ACCOUNT) {
  // Running on Render (environment variable set)
  serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
} else {
  // Running locally (read from file)
  serviceAccount = require('./serviceAccountKey.json');
}

// Initialize Firebase Admin
admin.initializeApp({
  credential: admin.credential.cert(serviceAccount)
});

const db = admin.firestore();
const app = express();

// --- BULLETPROOF CORS CONFIG (handles OPTIONS) ---
const corsOptions = {
  origin: '*', // Allow all origins for testing
  methods: ['GET', 'POST', 'DELETE', 'PUT', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With']
};
app.use(cors(corsOptions));
app.options('*', cors(corsOptions));

// Body parsing middleware (must come after CORS)
app.use(express.json());

// -------------------- SUBSCRIPTION / TRIAL MIDDLEWARE --------------------
const checkSubscription = async (req, res, next) => {
  try {
    const schoolRef = db.collection('schools').doc('default');
    const schoolDoc = await schoolRef.get();

    if (!schoolDoc.exists) {
      await schoolRef.set({
        trialStartDate: new Date().toISOString(),
        isSubscribed: false,
        subscriptionEndDate: null
      });
      return next();
    }

    const data = schoolDoc.data();
    const trialStart = new Date(data.trialStartDate);
    const trialEnd = new Date(trialStart);
    trialEnd.setDate(trialEnd.getDate() + 30); 

    const now = new Date();
    if (!data.isSubscribed && now > trialEnd) {
      return res.status(403).json({ 
        error: 'Trial expired. Please subscribe to continue managing your school data.' 
      });
    }
    next();
  } catch (error) {
    console.error('Subscription check error:', error);
    res.status(500).json({ error: 'Internal server error checking subscription' });
  }
};

// -------------------- TEST ENDPOINTS --------------------
app.get('/', (req, res) => {
  res.json({ message: 'Backend is working!' });
});

app.get('/api/test', (req, res) => {
  res.json({ status: 'ok', message: 'API is ready' });
});

// -------------------- SUBSCRIPTION STATUS --------------------
app.get('/api/subscription/status', async (req, res) => {
  try {
    const schoolRef = db.collection('schools').doc('default');
    const schoolDoc = await schoolRef.get();

    if (!schoolDoc.exists) {
      return res.json({
        isSubscribed: false,
        trialStartDate: new Date().toISOString(),
        trialExpired: false
      });
    }

    const data = schoolDoc.data();
    const trialStart = new Date(data.trialStartDate);
    const trialEnd = new Date(trialStart);
    trialEnd.setDate(trialEnd.getDate() + 30);

    const now = new Date();
    const trialExpired = !data.isSubscribed && now > trialEnd;

    res.json({
      isSubscribed: data.isSubscribed,
      trialStartDate: data.trialStartDate,
      trialEndDate: trialEnd.toISOString(),
      trialExpired: trialExpired
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// -------------------- ACTIVATE SUBSCRIPTION --------------------
app.post('/api/subscription/activate', async (req, res) => {
  try {
    const schoolRef = db.collection('schools').doc('default');
    const oneYearFromNow = new Date();
    oneYearFromNow.setFullYear(oneYearFromNow.getFullYear() + 1);

    await schoolRef.update({
      isSubscribed: true,
      subscriptionEndDate: oneYearFromNow.toISOString(),
    });
    res.json({ message: 'Subscription activated successfully!' });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// -------------------- STUDENTS --------------------
app.get('/api/students', async (req, res) => {
  try {
    const snapshot = await db.collection('students').get();
    const students = [];
    snapshot.forEach(doc => students.push({ id: doc.id, ...doc.data() }));
    res.json(students);
  } catch (error) { 
    res.status(500).json({ error: error.message }); 
  }
});

app.post('/api/students', checkSubscription, async (req, res) => {
  try {
    const { name, class: className, rollNo } = req.body;
    if (!name || !className || !rollNo) {
      return res.status(400).json({ error: 'All fields required' });
    }
    
    const newStudent = { 
      name, 
      class: className, 
      rollNo, 
      attendance: {}, 
      createdAt: new Date().toISOString() 
    };
    const docRef = await db.collection('students').add(newStudent);
    res.status(201).json({ message: 'Student added', id: docRef.id });
  } catch (error) { 
    res.status(500).json({ error: error.message }); 
  }
});

app.delete('/api/students/:id', checkSubscription, async (req, res) => {
  try {
    await db.collection('students').doc(req.params.id).delete();
    res.json({ message: 'Student deleted' });
  } catch (error) { 
    res.status(500).json({ error: error.message }); 
  }
});

app.get('/api/student-by-roll/:rollNo', async (req, res) => {
  try {
    const snapshot = await db.collection('students')
      .where('rollNo', '==', parseInt(req.params.rollNo))
      .get();
    if (snapshot.empty) {
      return res.status(404).json({ error: 'Student not found' });
    }
    let data = null;
    snapshot.forEach(doc => data = { id: doc.id, ...doc.data() });
    res.json(data);
  } catch (error) { 
    res.status(500).json({ error: error.message }); 
  }
});

// -------------------- ATTENDANCE --------------------
app.post('/api/attendance', checkSubscription, async (req, res) => {
  try {
    const { studentId, date, status } = req.body;
    if (!studentId || !date || !status) {
      return res.status(400).json({ error: 'Missing fields' });
    }
    await db.collection('students').doc(studentId).update({ 
      [`attendance.${date}`]: status 
    });
    res.json({ message: 'Attendance marked' });
  } catch (error) { 
    res.status(500).json({ error: error.message }); 
  }
});

app.get('/api/attendance/:studentId', async (req, res) => {
  try {
    const doc = await db.collection('students').doc(req.params.studentId).get();
    if (!doc.exists) {
      return res.status(404).json({ error: 'Student not found' });
    }
    res.json(doc.data().attendance || {});
  } catch (error) { 
    res.status(500).json({ error: error.message }); 
  }
});

// -------------------- RESULTS --------------------
app.post('/api/results', checkSubscription, async (req, res) => {
  try {
    const { studentId, subject, term, score } = req.body;
    if (!studentId || !subject || !term || score === undefined) {
      return res.status(400).json({ error: 'Missing fields' });
    }

    const studentRef = db.collection('students').doc(studentId);
    const studentDoc = await studentRef.get();
    if (!studentDoc.exists) {
      return res.status(404).json({ error: 'Student not found' });
    }

    await db.collection('results').add({
      studentId,
      rollNo: studentDoc.data().rollNo,
      subject,
      term,
      score: Number(score),
      uploadedAt: new Date().toISOString()
    });
    res.status(201).json({ message: 'Result uploaded' });
  } catch (error) { 
    res.status(500).json({ error: error.message }); 
  }
});

app.get('/api/results/roll/:rollNo', async (req, res) => {
  try {
    const snapshot = await db.collection('results')
      .where('rollNo', '==', parseInt(req.params.rollNo))
      .orderBy('term', 'desc')
      .get();
    const results = [];
    snapshot.forEach(doc => results.push({ id: doc.id, ...doc.data() }));
    res.json(results);
  } catch (error) { 
    res.status(500).json({ error: error.message }); 
  }
});

// -------------------- START SERVER --------------------
const PORT = process.env.PORT || 5000;
app.listen(PORT, () => {
  console.log('✅ Firebase API running on port ' + PORT);
});