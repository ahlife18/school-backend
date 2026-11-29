require('dotenv').config();
const express = require('express');
const cors = require('cors');
const { createClient } = require('@supabase/supabase-js');

const app = express();
app.use(cors());
app.use(express.json());

if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
  console.error('❌ Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY in .env');
  process.exit(1);
}

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY,
  { auth: { persistSession: false } }
);

// Health check
app.get('/', (req, res) => res.json({ ok: true, service: 'School Management API' }));

// =========================================================
//  SCHOOLS  (SchoolSignUp / SignUps -> registerSchool)
// =========================================================
app.post('/api/schools', async (req, res) => {
  const { name, adminEmail } = req.body;
  if (!name || !adminEmail) {
    return res.status(400).json({ error: 'name and adminEmail are required' });
  }

  const { data, error } = await supabase
    .from('schools')
    .insert([{ name, admin_email: adminEmail }])
    .select()
    .single();

  if (error) return res.status(500).json({ error: error.message });
  res.json(data.id); // raw id string
});

// =========================================================
//  STUDENTS
// =========================================================
app.get('/api/students', async (req, res) => {
  const { schoolId } = req.query;
  if (!schoolId) return res.status(400).json({ error: 'schoolId is required' });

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

app.post('/api/students', async (req, res) => {
  const { name, class: className, rollNo, schoolId } = req.body;
  if (!name || !className || !rollNo || !schoolId) {
    return res.status(400).json({ error: 'Missing required fields' });
  }

  const { data, error } = await supabase
    .from('students')
    .insert([{ name, class: className, roll_no: rollNo, school_id: schoolId }])
    .select()
    .single();

  if (error) return res.status(500).json({ error: error.message });
  res.json(data);
});

app.delete('/api/students/:id', async (req, res) => {
  const { id } = req.params;
  const { schoolId } = req.body;

  let query = supabase.from('students').delete().eq('id', id);
  if (schoolId) query = query.eq('school_id', schoolId);

  const { error } = await query;
  if (error) return res.status(500).json({ error: error.message });
  res.json({ success: true });
});

// =========================================================
//  ATTENDANCE
// =========================================================
app.post('/api/attendance', async (req, res) => {
  const { studentId, date, status } = req.body;
  if (!studentId || !date || !status) {
    return res.status(400).json({ error: 'studentId, date, status are required' });
  }

  const { data: student, error: fetchErr } = await supabase
    .from('students')
    .select('attendance')
    .eq('id', studentId)
    .single();

  if (fetchErr || !student) return res.status(404).json({ error: 'Student not found' });

  const newAttendance = { ...(student.attendance || {}), [date]: status };

  const { error } = await supabase
    .from('students')
    .update({ attendance: newAttendance })
    .eq('id', studentId);

  if (error) return res.status(500).json({ error: error.message });
  res.json({ success: true });
});

// =========================================================
//  RESULTS
// =========================================================
app.post('/api/results', async (req, res) => {
  const { studentId, subject, term, score, schoolId } = req.body;
  if (!studentId || !subject || !term || score === undefined || !schoolId) {
    return res.status(400).json({ error: 'Missing required fields' });
  }

  const { error } = await supabase
    .from('results')
    .insert([{ school_id: schoolId, student_id: studentId, subject, term, score }]);

  if (error) return res.status(500).json({ error: error.message });
  res.json({ success: true });
});

app.get('/api/results/roll/:rollNo', async (req, res) => {
  const { rollNo } = req.params;
  const { schoolId } = req.query;
  if (!schoolId) return res.status(400).json({ error: 'schoolId is required' });

  const { data: student, error: sErr } = await supabase
    .from('students')
    .select('id')
    .eq('roll_no', Number(rollNo))
    .eq('school_id', schoolId)
    .maybeSingle();

  if (sErr) return res.status(500).json({ error: sErr.message });
  if (!student) return res.status(404).json({ error: 'Student not found' });

  const { data, error } = await supabase
    .from('results')
    .select('*')
    .eq('student_id', student.id)
    .order('created_at', { ascending: true });

  if (error) return res.status(500).json({ error: error.message });
  res.json(data);
});

// =========================================================
//  STUDENT BY ROLL  (ParentPortal)
// =========================================================
app.get('/api/student-by-roll/:rollNo', async (req, res) => {
  const { rollNo } = req.params;
  const { schoolId } = req.query;
  if (!schoolId) return res.status(400).json({ error: 'schoolId is required' });

  const { data, error } = await supabase
    .from('students')
    .select('*')
    .eq('roll_no', Number(rollNo))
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
//  SUBSCRIPTIONS
// =========================================================
app.get('/api/subscription/status', async (req, res) => {
  const { schoolId } = req.query;
  if (!schoolId) return res.status(400).json({ error: 'schoolId is required' });

  const { data, error } = await supabase
    .from('subscriptions')
    .select('is_subscribed, trial_end_date')
    .eq('school_id', schoolId)
    .maybeSingle();

  if (error) return res.status(500).json({ error: error.message });

  if (!data) return res.json({ isSubscribed: false, trialEndDate: null, trialExpired: true });

  const trialEnd = data.trial_end_date ? new Date(data.trial_end_date) : null;
  const trialExpired = trialEnd ? trialEnd < new Date() : true;

  res.json({
    isSubscribed: data.is_subscribed,
    trialEndDate: data.trial_end_date,
    trialExpired,
  });
});

// MVP: trusts the frontend Paystack callback. Add Paystack webhook verification before production.
app.post('/api/subscription/activate', async (req, res) => {
  const { schoolId } = req.body;
  if (!schoolId) return res.status(400).json({ error: 'schoolId is required' });

  const { error } = await supabase
    .from('subscriptions')
    .upsert(
      { school_id: schoolId, is_subscribed: true, updated_at: new Date().toISOString() },
      { onConflict: 'school_id' }
    );

  if (error) return res.status(500).json({ error: error.message });
  res.json({ success: true });
});

// =========================================================
const PORT = process.env.PORT || 5000;
app.listen(PORT, () => console.log(`✅ API running on http://localhost:${PORT}`));