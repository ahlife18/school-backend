const express = require('express');
const admin = require('firebase-admin');
const cors = require('cors');

// --- LOAD SERVICE ACCOUNT (WORKS LOCALLY AND ON RENDER) ---
let serviceAccount;
if (process.env.FIREBASE_SERVICE_ACCOUNT) {
  serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
} else {
  serviceAccount = require('./serviceAccountKey.json');
}

admin.initializeApp({
  credential: admin.credential.cert(serviceAccount)
});

const db = admin.firestore();
const app = express();

// --- CORS CONFIG (handles OPTIONS automatically) ---
const corsOptions = {
  origin: '*',
  methods: ['GET', 'POST', 'DELETE', 'PUT', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With']
};
app.use(cors(corsOptions));

app.use(express.json());

// -------------------- SUBSCRIPTION / TRIAL MIDDLEWARE --------------------
const checkSubscription = async (req, res, next) => {
  const schoolId = req.body.schoolId || req.query.schoolId;
  if (!schoolId) {
    return res.status(400).json({ error: 'School ID is required' });
  }

  try {
    const schoolRef = db.collection('schools').doc(schoolId);
    const schoolDoc = await schoolRef.get();

    if (!schoolDoc.exists) {
      await schoolRef.set({
        trialStartDate: new Date().toISOString(),
        isSubscribed: false,
        subscriptionEndDate: null,
        schoolId: schoolId
      });
      return next();
    }

    const data = schoolDoc.data();
    const trialStart = new Date(data.trialStartDate);
    const trialEnd = new Date(trialStart);
    trialEnd.setDate(trialEnd.getDate() + 30);

    const now = new Date();

    // ✅ FIX: Accept both spellings (isSubscribed OR isSubScribed)
    const isSubscribed = data.isSubscribed || data.isSubScribed;

    if (!isSubscribed && now > trialEnd) {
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
  const { schoolId } = req.query;
  if (!schoolId) {
    return res.status(400).json({ error: 'School ID is required' });
  }

  try {
    const schoolRef = db.collection('schools').doc(schoolId);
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
    const isSubscribed = data.isSubscribed || data.isSubScribed;
    const trialExpired = !isSubscribed && now > trialEnd;

    res.json({
      isSubscribed: isSubscribed,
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
  const { schoolId } = req.body;
  if (!schoolId) {
    return res.status(400).json({ error: 'School ID is required' });
  }

  try {
    const schoolRef = db.collection('schools').doc(schoolId);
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
  const { schoolId } = req.query;
  if (!schoolId) {
    return res.status(400).json({ error: 'School ID is required' });
  }

  try {
    const snapshot = await db.collection('students')
      .where('schoolId', '==', schoolId)
      .get();
    const students = [];
    snapshot.forEach(doc => students.push({ id: doc.id, ...doc.data() }));
    res.json(students);
  } catch (error) { 
    res.status(500).json({ error: error.message }); 
  }
});

app.post('/api/students', checkSubscription, async (req, res) => {
  const { name, class: className, rollNo, schoolId } = req.body;
  if (!name || !className || !rollNo || !schoolId) {
    return res.status(400).json({ error: 'All fields including schoolId are required' });
  }
  
  try {
    const newStudent = { 
      name, 
      class: className, 
      rollNo, 
      schoolId,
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
  const { schoolId } = req.body;
  if (!schoolId) {
    return res.status(400).json({ error: 'School ID is required' });
  }

  try {
    const doc = await db.collection('students').doc(req.params.id).get();
    if (!doc.exists) {
      return res.status(404).json({ error: 'Student not found' });
    }
    if (doc.data().schoolId !== schoolId) {
      return res.status(403).json({ error: 'Unauthorized' });
    }
    await db.collection('students').doc(req.params.id).delete();
    res.json({ message: 'Student deleted' });
  } catch (error) { 
    res.status(500).json({ error: error.message }); 
  }
});

app.get('/api/student-by-roll/:rollNo', async (req, res) => {
  const { schoolId } = req.query;
  if (!schoolId) {
    return res.status(400).json({ error: 'School ID is required' });
  }

  try {
    const snapshot = await db.collection('students')
      .where('rollNo', '==', parseInt(req.params.rollNo))
      .where('schoolId', '==', schoolId)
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
  const { studentId, date, status, schoolId } = req.body;
  if (!studentId || !date || !status || !schoolId) {
    return res.status(400).json({ error: 'Missing fields' });
  }

  try {
    const studentRef = db.collection('students').doc(studentId);
    const studentDoc = await studentRef.get();
    if (!studentDoc.exists) {
      return res.status(404).json({ error: 'Student not found' });
    }
    if (studentDoc.data().schoolId !== schoolId) {
      return res.status(403).json({ error: 'Unauthorized' });
    }
    await studentRef.update({ 
      [`attendance.${date}`]: status 
    });
    res.json({ message: 'Attendance marked' });
  } catch (error) { 
    res.status(500).json({ error: error.message }); 
  }
});

app.get('/api/attendance/:studentId', async (req, res) => {
  const { schoolId } = req.query;
  if (!schoolId) {
    return res.status(400).json({ error: 'School ID is required' });
  }

  try {
    const doc = await db.collection('students').doc(req.params.studentId).get();
    if (!doc.exists) {
      return res.status(404).json({ error: 'Student not found' });
    }
    if (doc.data().schoolId !== schoolId) {
      return res.status(403).json({ error: 'Unauthorized' });
    }
    res.json(doc.data().attendance || {});
  } catch (error) { 
    res.status(500).json({ error: error.message }); 
  }
});

// -------------------- RESULTS --------------------
app.post('/api/results', checkSubscription, async (req, res) => {
  const { studentId, subject, term, score, schoolId } = req.body;
  if (!studentId || !subject || !term || score === undefined || !schoolId) {
    return res.status(400).json({ error: 'Missing fields' });
  }

  try {
    const studentRef = db.collection('students').doc(studentId);
    const studentDoc = await studentRef.get();
    if (!studentDoc.exists) {
      return res.status(404).json({ error: 'Student not found' });
    }
    if (studentDoc.data().schoolId !== schoolId) {
      return res.status(403).json({ error: 'Unauthorized' });
    }

    await db.collection('results').add({
      studentId,
      rollNo: studentDoc.data().rollNo,
      subject,
      term,
      score: Number(score),
      schoolId,
      uploadedAt: new Date().toISOString()
    });
    res.status(201).json({ message: 'Result uploaded' });
  } catch (error) { 
    res.status(500).json({ error: error.message }); 
  }
});

app.get('/api/results/roll/:rollNo', async (req, res) => {
  const { schoolId } = req.query;
  if (!schoolId) {
    return res.status(400).json({ error: 'School ID is required' });
  }

  try {
    const snapshot = await db.collection('results')
      .where('rollNo', '==', parseInt(req.params.rollNo))
      .where('schoolId', '==', schoolId)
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
  console.log('✅ Multi‑school Firebase API running on port ' + PORT);
});