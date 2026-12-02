require('dotenv').config();
const express = require('express');
const cors = require('cors');
const { createClient } = require('@supabase/supabase-js');

if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
  console.error('❌ Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY in .env');
  process.exit(1);
}

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY,
  { auth: { persistSession: false } }
);

const app = express();
app.use(cors({ origin: '*', methods: ['GET','POST','DELETE','PUT','OPTIONS'], allowedHeaders: ['Content-Type','Authorization'] }));
app.use(express.json());

// =========================================================
//  SUBSCRIPTION MIDDLEWARE (mirrors your old checkSubscription)
// =========================================================
async function checkSubscription(req, res, next) {
  const schoolId = req.body?.schoolId || req.query?.schoolId;
  if (!schoolId) return res.status(400).json({ error: 'School ID is required' });

  try {
    const { data: sub, error } = await supabase
      .from('subscriptions')
      .select('is_subscribed, trial_end_date')
      .eq('school_id', schoolId)
      .maybeSingle();

    if (error) throw error;

    // If no row exists yet, auto-create a 30-day trial
    if (!sub) {
      const trialEnd = new Date();
      trialEnd.setDate(trialEnd.getDate() + 30);
      const { error: insErr } = await supabase
        .from('subscriptions')
        .insert([{ school_id: schoolId, trial_end_date: trialEnd.toISOString() }]);
      if (insErr) throw insErr;
      return next();
    }

    if (!sub.is_subscribed) {
      const trialEnd = sub.trial_end_date ? new Date(sub.trial_end_date) : new Date(0);
      if (new Date() > trialEnd) {
        return res.status(403).json({
          error: 'Trial expired. Please subscribe to continue managing your school data.'
        });
      }
    }
    next();
  } catch (err) {
    console.error('Subscription check error:', err);
    res.status(500).json({ error: 'Internal server error checking subscription' });
  }
}

// =========================================================
//  HEALTH
// =========================================================
app.get('/', (req, res) => res.json({ message: 'Backend is working!' }));
app.get('/api/test', (req, res) => res.json({ status: 'ok', message: 'API is ready' }));

// =========================================================
//  SCHOOLS (public registration — no subscription gate)
// =========================================================
app.post('/api/schools', async (req, res) => {
  const { name, adminEmail } = req.body;
  
  // 1. Log what the backend receives (check your Render logs for this)
  console.log("👉 Received registration request:", { name, adminEmail });

  if (!name || !adminEmail) {
    return res.status(400).json({ error: 'name and adminEmail are required' });
  }

  try {
    // 2. Try to insert into Supabase
    const { data, error } = await supabase
      .from('schools')
      .insert([{ name: name, admin_email: adminEmail }])
      .select()
      .single();

    // 3. If Supabase rejects it, throw the error to the catch block
    if (error) {
      throw error;
    }

    res.json(data.id);
  } catch (error) {
    // 4. Log the REAL error to Render so you can see it
    console.error("❌ SUPABASE ERROR:", error.message);
    
    // 5. Send a readable error back to the frontend
    res.status(500).json({ error: error.message });
  }
});

// =========================================================
//  SUBSCRIPTION STATUS
// =========================================================
app.get('/api/subscription/status', async (req, res) => {
  const { schoolId } = req.query;
  if (!schoolId) return res.status(400).json({ error: 'School ID is required' });

  try {
    const { data: sub, error } = await supabase
      .from('subscriptions')
      .select('is_subscribed, trial_end_date')
      .eq('school_id', schoolId)
      .maybeSingle();

    if (error) throw error;

    if (!sub) {
      const trialEnd = new Date();
      trialEnd.setDate(trialEnd.getDate() + 30);
      return res.json({
        isSubscribed: false,
        trialStartDate: new Date().toISOString(),
        trialEndDate: trialEnd.toISOString(),
        trialExpired: false,
      });
    }

    const trialEnd = sub.trial_end_date ? new Date(sub.trial_end_date) : new Date();
    const trialStart = new Date(trialEnd);
    trialStart.setDate(trialStart.getDate() - 30);
    const trialExpired = !sub.is_subscribed && new Date() > trialEnd;

    res.json({
      isSubscribed: sub.is_subscribed,
      trialStartDate: trialStart.toISOString(),
      trialEndDate: trialEnd.toISOString(),
      trialExpired,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// =========================================================
//  SUBSCRIPTION ACTIVATE
//  ⚠️ MVP only — for production add Paystack webhook verification
// =========================================================
app.post('/api/subscription/activate', async (req, res) => {
  const { schoolId } = req.body;
  if (!schoolId) return res.status(400).json({ error: 'School ID is required' });

  try {
    const oneYear = new Date();
    oneYear.setFullYear(oneYear.getFullYear() + 1);

    const { error } = await supabase
      .from('subscriptions')
      .upsert(
        {
          school_id: schoolId,
          is_subscribed: true,
          trial_end_date: oneYear.toISOString(),
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'school_id' }
      );

    if (error) throw error;

    await supabase
      .from('schools')
      .update({ subscription_end_date: oneYear.toISOString() })
      .eq('id', schoolId);

    res.json({ message: 'Subscription activated successfully!' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// =========================================================
//  STUDENTS
// =========================================================
app.get('/api/students', async (req, res) => {
  const { schoolId } = req.query;
  if (!schoolId) return res.status(400).json({ error: 'School ID is required' });

  const { data, error } = await supabase
    .from('students')
    .select('*')
    .eq('school_id', schoolId)
    .order('created_at', { ascending: true });

  if (error) return res.status(500).json({ error: error.message });

  res.json(
    data.map((s) => ({
      id: s.id,
      schoolId: s.school_id,
      name: s.name,
      class: s.class,
      rollNo: s.roll_no,
      attendance: s.attendance || {},
      createdAt: s.created_at,
    }))
  );
});

app.post('/api/students', checkSubscription, async (req, res) => {
  const { name, class: className, rollNo, schoolId } = req.body;
  if (!name || !className || !rollNo || !schoolId) {
    return res.status(400).json({ error: 'All fields including schoolId are required' });
  }

  const { data, error } = await supabase
    .from('students')
    .insert([{
      name,
      class: className,
      roll_no: rollNo,
      school_id: schoolId,
      attendance: {},
    }])
    .select()
    .single();

  if (error) return res.status(500).json({ error: error.message });
  res.status(201).json({ message: 'Student added', id: data.id });
});

app.delete('/api/students/:id', checkSubscription, async (req, res) => {
  const { schoolId } = req.body;
  if (!schoolId) return res.status(400).json({ error: 'School ID is required' });

  // Verify ownership before delete
  const { data: stu, error: fe } = await supabase
    .from('students')
    .select('school_id')
    .eq('id', req.params.id)
    .maybeSingle();

  if (fe) return res.status(500).json({ error: fe.message });
  if (!stu) return res.status(404).json({ error: 'Student not found' });
  if (stu.school_id !== schoolId) return res.status(403).json({ error: 'Unauthorized' });

  const { error } = await supabase.from('students').delete().eq('id', req.params.id);
  if (error) return res.status(500).json({ error: error.message });
  res.json({ message: 'Student deleted' });
});

app.get('/api/student-by-roll/:rollNo', async (req, res) => {
  const { schoolId } = req.query;
  if (!schoolId) return res.status(400).json({ error: 'School ID is required' });

  const { data, error } = await supabase
    .from('students')
    .select('*')
    .eq('roll_no', Number(req.params.rollNo))
    .eq('school_id', schoolId)
    .maybeSingle();

  if (error) return res.status(500).json({ error: error.message });
  if (!data) return res.status(404).json({ error: 'Student not found' });

  res.json({
    id: data.id,
    name: data.name,
    class: data.class,
    rollNo: data.roll_no,
    attendance: data.attendance || {},
  });
});

// =========================================================
//  ATTENDANCE
// =========================================================
app.post('/api/attendance', checkSubscription, async (req, res) => {
  const { studentId, date, status, schoolId } = req.body;
  if (!studentId || !date || !status || !schoolId) {
    return res.status(400).json({ error: 'Missing fields' });
  }
 
  const { data: stu, error: fe } = await supabase
    .from('students')
    .select('attendance, school_id')
    .eq('id', studentId)
    .maybeSingle();

  if (fe) return res.status(500).json({ error: fe.message });
  if (!stu) return res.status(404).json({ error: 'Student not found' });
  if (stu.school_id !== schoolId) return res.status(403).json({ error: 'Unauthorized' });

  const newAttendance = { ...(stu.attendance || {}), [date]: status };

  const { error } = await supabase
    .from('students')
    .update({ attendance: newAttendance })
    .eq('id', studentId);

  if (error) return res.status(500).json({ error: error.message });
  res.json({ message: 'Attendance marked' });
});

app.get('/api/attendance/:studentId', async (req, res) => {
  const { schoolId } = req.query;
  if (!schoolId) return res.status(400).json({ error: 'School ID is required' });

  const { data, error } = await supabase
    .from('students')
    .select('attendance, school_id')
    .eq('id', req.params.studentId)
    .maybeSingle();

  if (error) return res.status(500).json({ error: error.message });
  if (!data) return res.status(404).json({ error: 'Student not found' });
  if (data.school_id !== schoolId) return res.status(403).json({ error: 'Unauthorized' });

  res.json(data.attendance || {});
});

// =========================================================
//  RESULTS (denormalizes roll_no, mirrors old Firebase shape)
// =========================================================
app.post('/api/results', checkSubscription, async (req, res) => {
  const { studentId, subject, term, score, schoolId } = req.body;
  if (!studentId || !subject || !term || score === undefined || !schoolId) {
    return res.status(400).json({ error: 'Missing fields' });
  }

  const { data: stu, error: fe } = await supabase
    .from('students')
    .select('roll_no, school_id')
    .eq('id', studentId)
    .maybeSingle();

  if (fe) return res.status(500).json({ error: fe.message });
  if (!stu) return res.status(404).json({ error: 'Student not found' });
  if (stu.school_id !== schoolId) return res.status(403).json({ error: 'Unauthorized' });

  const { error } = await supabase.from('results').insert([{
    school_id: schoolId,
    student_id: studentId,
    roll_no: stu.roll_no,
    subject,
    term,
    score: Number(score),
  }]);

  if (error) return res.status(500).json({ error: error.message });
  res.status(201).json({ message: 'Result uploaded' });
});

app.get('/api/results/roll/:rollNo', async (req, res) => {
  const { schoolId } = req.query;
  if (!schoolId) return res.status(400).json({ error: 'School ID is required' });

  const { data, error } = await supabase
    .from('results')
    .select('*')
    .eq('roll_no', Number(req.params.rollNo))
    .eq('school_id', schoolId)
    .order('term', { ascending: false });

  if (error) return res.status(500).json({ error: error.message });
  res.json(data);
});

// =========================================================
const PORT = process.env.PORT || 5000;
app.listen(PORT, () => {
  console.log('✅ Supabase API running on http://localhost:' + PORT);
  console.log('📍 Supabase:', process.env.SUPABASE_URL);
});