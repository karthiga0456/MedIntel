import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Alarm,
  Pill,
  Clock,
  CheckCircle,
  XCircle,
  Warning,
  BellRinging,
  CalendarCheck,
  Package,
  Plus,
  Trash,
  ArrowsClockwise,
  X,
  WarningCircle,
} from '@phosphor-icons/react';
import { api } from '../services/api';
import { useToast } from '../contexts/ToastContext';

const FREQUENCY_OPTIONS = [
  { value: 'once_daily', label: 'Once Daily', defaultTimings: ['08:00'] },
  { value: 'twice_daily', label: 'Twice Daily', defaultTimings: ['08:00', '20:00'] },
  { value: 'three_times_daily', label: 'Three Times Daily', defaultTimings: ['08:00', '14:00', '20:00'] },
  { value: 'four_times_daily', label: 'Four Times Daily', defaultTimings: ['08:00', '12:00', '16:00', '20:00'] },
  { value: 'every_8_hours', label: 'Every 8 Hours', defaultTimings: ['06:00', '14:00', '22:00'] },
  { value: 'every_6_hours', label: 'Every 6 Hours', defaultTimings: ['06:00', '12:00', '18:00', '00:00'] },
  { value: 'every_12_hours', label: 'Every 12 Hours', defaultTimings: ['08:00', '20:00'] },
  { value: 'weekly', label: 'Weekly', defaultTimings: ['09:00'] },
  { value: 'custom', label: 'Custom Timings', defaultTimings: ['09:00'] },
];

const FORM_OPTIONS = ['tablet', 'capsule', 'syrup', 'injection', 'drops', 'inhaler', 'ointment', 'other'];

function todayISO(offsetDays = 0) {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function formatFrequency(freq) {
  const found = FREQUENCY_OPTIONS.find(f => f.value === freq);
  return found ? found.label : (freq || 'Custom').replaceAll('_', ' ');
}

function formatDateTime(val) {
  if (!val) return '—';
  const d = new Date(val);
  if (Number.isNaN(d.getTime())) return String(val);
  return d.toLocaleString([], { dateStyle: 'short', timeStyle: 'short' });
}

export default function MedicineReminders() {
  const toast = useToast();
  const [searchParams] = useSearchParams();

  const [activeTab, setActiveTab] = useState('upcoming'); // 'upcoming' | 'medicines' | 'history' | 'notifications'
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const [dashboard, setDashboard] = useState({
    upcoming_reminders: [],
    due_now_count: 0,
    upcoming_today_count: 0,
    medicines: [],
    refill_reminders: [],
    adherence: {
      taken_count: 0,
      missed_count: 0,
      pending_count: 0,
      overdue_count: 0,
      total_logged: 0,
      adherence_percentage: null,
      status_label: 'No Logged Doses',
      per_medicine: [],
    },
    notifications: [],
  });

  const [patients, setPatients] = useState([]);
  const [prescriptions, setPrescriptions] = useState([]);
  const [filterPatientId, setFilterPatientId] = useState(searchParams.get('patient_id') || '');

  // History tab filters & state
  const [historyItems, setHistoryItems] = useState([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyFilterMed, setHistoryFilterMed] = useState('');
  const [historyFilterStatus, setHistoryFilterStatus] = useState('all');
  const [historyDateFrom, setHistoryDateFrom] = useState('');
  const [historyDateTo, setHistoryDateTo] = useState('');

  // Add/Edit Medicine modal
  const [showMedModal, setShowMedModal] = useState(false);
  const [editingMed, setEditingMed] = useState(null);
  const [submittingMed, setSubmittingMed] = useState(false);
  const [medErrors, setMedErrors] = useState({});
  const [medSuggestions, setMedSuggestions] = useState([]);
  const suggestTimeoutRef = useRef(null);

  const [medForm, setMedForm] = useState({
    name: '',
    dosage: '',
    form: 'tablet',
    patient_id: searchParams.get('patient_id') || '',
    prescription_id: searchParams.get('prescription_id') || '',
    frequency: 'twice_daily',
    start_date: todayISO(0),
    end_date: todayISO(7),
    timings: ['08:00', '20:00'],
    total_quantity: 30,
    remaining_quantity: 30,
    dose_quantity: 1,
    refill_threshold: 5,
    instructions: '',
    notes: '',
  });

  // Refill modal
  const [refillTarget, setRefillTarget] = useState(null);
  const [refillQty, setRefillQty] = useState('30');
  const [refilling, setRefilling] = useState(false);

  // Delete confirmation modal
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [deleting, setDeleting] = useState(false);
  const [markingId, setMarkingId] = useState(null);

  // Browser notification opt-in
  const [browserNotifSupported] = useState(() => typeof window !== 'undefined' && 'Notification' in window);
  const [browserNotifPerm, setBrowserNotifPerm] = useState(() =>
    typeof window !== 'undefined' && 'Notification' in window ? window.Notification.permission : 'denied'
  );
  const alertedEntryIdsRef = useRef(new Set());

  const loadReferenceData = useCallback(async () => {
    try {
      const [ptRes, rxRes] = await Promise.allSettled([
        api.patients.list({ size: 100 }),
        api.prescriptions.list({ size: 50 }),
      ]);
      if (ptRes.status === 'fulfilled') setPatients(ptRes.value?.items || []);
      if (rxRes.status === 'fulfilled') setPrescriptions(rxRes.value?.items || []);
    } catch {
      // non-fatal
    }
  }, []);

  const loadDashboard = useCallback(async (silent = false) => {
    try {
      if (!silent) setLoading(true);
      setError(null);
      const data = await api.reminders.getDashboard(filterPatientId || null);
      setDashboard(data);

      // Trigger browser notification / toast for newly due_soon doses
      const dueSoon = (data?.upcoming_reminders || []).filter(r => r.due_state === 'due_soon');
      for (const item of dueSoon) {
        if (!alertedEntryIdsRef.current.has(item.id)) {
          alertedEntryIdsRef.current.add(item.id);
          if (browserNotifSupported && browserNotifPerm === 'granted') {
            try {
              new window.Notification(`MedIntel Medicine Reminder: ${item.medicine_name}`, {
                body: `${item.dosage} scheduled at ${item.scheduled_time}. ${item.instructions || ''}`.trim(),
              });
            } catch {
              // ignore browser notification runtime issues
            }
          }
        }
      }
    } catch (err) {
      if (!silent) setError(err.message || 'Failed to load medicine reminders.');
    } finally {
      if (!silent) setLoading(false);
    }
  }, [filterPatientId, browserNotifPerm, browserNotifSupported]);

  const loadHistory = useCallback(async () => {
    try {
      setHistoryLoading(true);
      const res = await api.reminders.getHistory({
        medicine_id: historyFilterMed || undefined,
        patient_id: filterPatientId || undefined,
        status: historyFilterStatus !== 'all' ? historyFilterStatus : undefined,
        date_from: historyDateFrom || undefined,
        date_to: historyDateTo || undefined,
      });
      setHistoryItems(res?.items || []);
    } catch (err) {
      toast.error(err.message || 'Failed to load medication history.', 'History Error');
    } finally {
      setHistoryLoading(false);
    }
  }, [historyFilterMed, filterPatientId, historyFilterStatus, historyDateFrom, historyDateTo, toast]);

  useEffect(() => {
    loadReferenceData();
  }, [loadReferenceData]);

  useEffect(() => {
    loadDashboard();
    const timer = setInterval(() => loadDashboard(true), 60000);
    return () => clearInterval(timer);
  }, [loadDashboard]);

  useEffect(() => {
    if (activeTab === 'history') {
      loadHistory();
    }
  }, [activeTab, loadHistory]);

  // Open modal automatically if redirected from Digital Prescriptions with prescription_id
  useEffect(() => {
    const rxParam = searchParams.get('prescription_id');
    if (rxParam) {
      setShowMedModal(true);
    }
  }, [searchParams]);

  const handleEnableBrowserAlerts = async () => {
    if (!browserNotifSupported) {
      toast.warning('Browser notifications are not supported on this device.', 'Unavailable');
      return;
    }
    try {
      const permission = await window.Notification.requestPermission();
      setBrowserNotifPerm(permission);
      if (permission === 'granted') {
        toast.success('Browser reminder notifications enabled.', 'Alerts Active');
      } else {
        toast.info('In-app reminders and notification center alerts remain active.', 'Permission Declined');
      }
    } catch {
      toast.info('Using in-app notification alerts.', 'Alerts Active');
    }
  };

  const handleCheckNotificationsNow = async () => {
    try {
      await api.reminders.checkNotifications(120);
      await loadDashboard(true);
      toast.success('Checked upcoming medication timings and refill levels.', 'Reminders Synced');
    } catch (err) {
      toast.error(err.message || 'Could not sync notifications.', 'Sync Failed');
    }
  };

  const handleNameChange = (val) => {
    setMedForm(prev => ({ ...prev, name: val }));
    setMedErrors(prev => ({ ...prev, name: undefined }));
    clearTimeout(suggestTimeoutRef.current);
    if (val.trim().length >= 2) {
      suggestTimeoutRef.current = setTimeout(async () => {
        try {
          const hits = await api.medicines.search(val.trim());
          setMedSuggestions((hits || []).slice(0, 5));
        } catch {
          setMedSuggestions([]);
        }
      }, 280);
    } else {
      setMedSuggestions([]);
    }
  };

  const handleFrequencyChange = (freq) => {
    const preset = FREQUENCY_OPTIONS.find(f => f.value === freq);
    setMedForm(prev => ({
      ...prev,
      frequency: freq,
      timings: preset && !editingMed ? [...preset.defaultTimings] : prev.timings,
    }));
  };

  const handleTimingChange = (idx, value) => {
    setMedForm(prev => {
      const next = [...prev.timings];
      next[idx] = value;
      return { ...prev, timings: next };
    });
    setMedErrors(prev => ({ ...prev, timings: undefined }));
  };

  const addTimingSlot = () => {
    setMedForm(prev => ({ ...prev, timings: [...prev.timings, '12:00'] }));
  };

  const removeTimingSlot = (idx) => {
    setMedForm(prev => {
      if (prev.timings.length <= 1) return prev;
      return { ...prev, timings: prev.timings.filter((_, i) => i !== idx) };
    });
  };

  const openAddModal = () => {
    setEditingMed(null);
    setMedErrors({});
    setMedSuggestions([]);
    setMedForm({
      name: '',
      dosage: '',
      form: 'tablet',
      patient_id: filterPatientId || '',
      prescription_id: '',
      frequency: 'twice_daily',
      start_date: todayISO(0),
      end_date: todayISO(7),
      timings: ['08:00', '20:00'],
      total_quantity: 30,
      remaining_quantity: 30,
      dose_quantity: 1,
      refill_threshold: 5,
      instructions: '',
      notes: '',
    });
    setShowMedModal(true);
  };

  const openEditModal = (med) => {
    setEditingMed(med);
    setMedErrors({});
    setMedSuggestions([]);
    setMedForm({
      name: med.name,
      dosage: med.dosage,
      form: med.form || 'tablet',
      patient_id: med.patient_id || '',
      prescription_id: med.prescription_id || '',
      frequency: med.schedule?.frequency || 'once_daily',
      start_date: med.schedule?.start_date || todayISO(0),
      end_date: med.schedule?.end_date || todayISO(7),
      timings: med.schedule?.timings?.length ? [...med.schedule.timings] : ['08:00'],
      total_quantity: med.total_quantity,
      remaining_quantity: med.remaining_quantity,
      dose_quantity: med.dose_quantity || 1,
      refill_threshold: med.refill_threshold,
      instructions: med.instructions || '',
      notes: med.schedule?.notes || '',
    });
    setShowMedModal(true);
  };

  const validateMedForm = () => {
    const errs = {};
    if (!medForm.name.trim()) errs.name = 'Medicine name is required.';
    if (!medForm.dosage.trim()) errs.dosage = 'Dosage is required (e.g. 500mg).';
    if (!medForm.start_date) errs.start_date = 'Start date is required.';
    if (!medForm.end_date) errs.end_date = 'End date is required.';
    if (medForm.start_date && medForm.end_date && medForm.end_date < medForm.start_date) {
      errs.end_date = 'End date cannot be earlier than start date.';
    }
    const validTimings = medForm.timings.filter(t => /^([01]\d|2[0-3]):[0-5]\d$/.test(t));
    if (validTimings.length === 0 || validTimings.length !== medForm.timings.length) {
      errs.timings = 'All medication timings must be valid HH:MM values.';
    }
    if (Number(medForm.total_quantity) < 0 || Number(medForm.remaining_quantity) < 0) {
      errs.total_quantity = 'Quantities must be zero or greater.';
    }
    return errs;
  };

  const handleSaveMedicine = async (e) => {
    e.preventDefault();
    const errs = validateMedForm();
    if (Object.keys(errs).length > 0) {
      setMedErrors(errs);
      return;
    }

    const payload = {
      name: medForm.name.trim(),
      dosage: medForm.dosage.trim(),
      form: medForm.form,
      patient_id: medForm.patient_id || null,
      prescription_id: medForm.prescription_id || null,
      frequency: medForm.frequency,
      start_date: medForm.start_date,
      end_date: medForm.end_date,
      timings: Array.from(new Set(medForm.timings)).sort(),
      total_quantity: Number(medForm.total_quantity),
      remaining_quantity: Number(medForm.remaining_quantity),
      dose_quantity: Number(medForm.dose_quantity) || 1,
      refill_threshold: Number(medForm.refill_threshold),
      instructions: medForm.instructions.trim() || null,
      notes: medForm.notes.trim() || null,
    };

    try {
      setSubmittingMed(true);
      if (editingMed) {
        await api.reminders.updateMedicine(editingMed.id, payload);
        toast.success(`${payload.name} schedule updated.`, 'Schedule Updated');
      } else {
        await api.reminders.addMedicine(payload);
        toast.success(`${payload.name} added and reminders generated.`, 'Medicine Added');
      }
      setShowMedModal(false);
      await loadDashboard();
      if (activeTab === 'history') await loadHistory();
    } catch (err) {
      toast.error(err.message || 'Could not save medicine schedule.', 'Save Failed');
    } finally {
      setSubmittingMed(false);
    }
  };

  const handleMarkStatus = async (entryId, status) => {
    try {
      setMarkingId(entryId);
      const updated = await api.reminders.markStatus(entryId, status);
      toast.success(
        `${updated.medicine_name} (${updated.scheduled_time}) marked as ${status.toUpperCase()}.`,
        status === 'taken' ? 'Dose Taken' : 'Dose Missed'
      );
      if (updated.is_low_stock && status === 'taken') {
        toast.warning(
          `Only ${updated.remaining_quantity} ${updated.form}(s) left for ${updated.medicine_name}. Time to refill!`,
          'Low Supply Alert'
        );
      }
      await loadDashboard(true);
      if (activeTab === 'history') await loadHistory();
    } catch (err) {
      toast.error(err.message || 'Failed to update medication status.', 'Update Failed');
    } finally {
      setMarkingId(null);
    }
  };

  const handleRefillSubmit = async (e) => {
    e.preventDefault();
    if (!refillTarget) return;
    const qty = parseInt(refillQty, 10);
    if (Number.isNaN(qty) || qty <= 0) {
      toast.warning('Enter a positive refill quantity.', 'Invalid Quantity');
      return;
    }
    try {
      setRefilling(true);
      await api.reminders.refillMedicine(refillTarget.id, { added_quantity: qty });
      toast.success(`Added ${qty} unit(s) to ${refillTarget.name}.`, 'Supply Refilled');
      setRefillTarget(null);
      await loadDashboard(true);
    } catch (err) {
      toast.error(err.message || 'Refill failed.', 'Refill Error');
    } finally {
      setRefilling(false);
    }
  };

  const handleDismissRefill = async (refillId) => {
    try {
      await api.reminders.dismissRefill(refillId);
      toast.info('Refill reminder dismissed.', 'Dismissed');
      await loadDashboard(true);
    } catch (err) {
      toast.error(err.message || 'Could not dismiss refill reminder.', 'Action Failed');
    }
  };

  const handleDeleteMedicine = async () => {
    if (!deleteTarget) return;
    try {
      setDeleting(true);
      await api.reminders.deleteMedicine(deleteTarget.id);
      setDeleteTarget(null);
      toast.success('Medicine and all scheduled reminders removed.', 'Deleted');
      await loadDashboard();
      if (activeTab === 'history') await loadHistory();
    } catch (err) {
      toast.error(err.message || 'Failed to delete medicine.', 'Delete Failed');
    } finally {
      setDeleting(false);
    }
  };

  const getDueBadge = (dueState) => {
    if (dueState === 'overdue') return <span className="badge badge-danger">Overdue</span>;
    if (dueState === 'due_soon') return <span className="badge badge-warning">Due Soon</span>;
    if (dueState === 'completed') return <span className="badge badge-success">Taken</span>;
    if (dueState === 'missed') return <span className="badge badge-danger">Missed</span>;
    return <span className="badge badge-primary">Upcoming</span>;
  };

  const getAdherenceColor = (pct) => {
    if (pct === null || pct === undefined) return 'var(--accent-cyan)';
    if (pct >= 85) return 'var(--success-green)';
    if (pct >= 65) return 'var(--warning-yellow)';
    return 'var(--danger-red)';
  };

  const dueNowItems = dashboard.upcoming_reminders.filter(
    r => r.due_state === 'overdue' || r.due_state === 'due_soon'
  );

  return (
    <div className="module-view">
      {/* Header */}
      <header className="module-header" style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '16px' }}>
        <div>
          <h2>Medicine Reminder System</h2>
          <p className="subtitle">
            Manage medication schedules, receive timing &amp; low-supply refill alerts, and track adherence.
          </p>
        </div>
        <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
          {browserNotifSupported && browserNotifPerm !== 'granted' && (
            <button type="button" className="btn-secondary btn-sm" onClick={handleEnableBrowserAlerts}>
              <BellRinging size={15} /> Enable Browser Alerts
            </button>
          )}
          <button type="button" className="btn-secondary btn-sm" onClick={handleCheckNotificationsNow}>
            <ArrowsClockwise size={15} /> Sync Alerts
          </button>
          <button type="button" className="btn-primary" onClick={openAddModal}>
            <Plus size={16} weight="bold" /> Add Medicine
          </button>
        </div>
      </header>

      {/* KPI Strip */}
      <div className="grid-kpi">
        <div className="stat-card" style={{ '--stat-accent': dashboard.due_now_count > 0 ? 'var(--warning-yellow)' : 'var(--accent-cyan)' }}>
          <div className="stat-icon"><Alarm size={44} weight="fill" /></div>
          <div className="stat-label">Upcoming Today</div>
          <div className="stat-value">{dashboard.upcoming_today_count}</div>
          <div className={`stat-trend ${dashboard.due_now_count > 0 ? 'down' : 'neutral'}`}>
            {dashboard.due_now_count > 0 ? `${dashboard.due_now_count} due / overdue now` : 'On schedule'}
          </div>
        </div>

        <div className="stat-card" style={{ '--stat-accent': 'var(--success-green)' }}>
          <div className="stat-icon"><CheckCircle size={44} weight="fill" /></div>
          <div className="stat-label">Doses Taken</div>
          <div className="stat-value">{dashboard.adherence.taken_count}</div>
          <div className="stat-trend up">{dashboard.adherence.missed_count} missed total</div>
        </div>

        <div className="stat-card" style={{ '--stat-accent': getAdherenceColor(dashboard.adherence.adherence_percentage) }}>
          <div className="stat-icon"><CalendarCheck size={44} weight="fill" /></div>
          <div className="stat-label">Adherence Status</div>
          <div className="stat-value">
            {dashboard.adherence.adherence_percentage !== null
              ? `${dashboard.adherence.adherence_percentage}%`
              : '—'}
          </div>
          <div className="stat-trend neutral">{dashboard.adherence.status_label}</div>
        </div>

        <div className="stat-card" style={{ '--stat-accent': dashboard.refill_reminders.length > 0 ? 'var(--danger-red)' : 'var(--accent-violet)' }}>
          <div className="stat-icon"><Package size={44} weight="fill" /></div>
          <div className="stat-label">Refill Alerts</div>
          <div className="stat-value">{dashboard.refill_reminders.length}</div>
          <div className={`stat-trend ${dashboard.refill_reminders.length > 0 ? 'down' : 'up'}`}>
            {dashboard.refill_reminders.length > 0 ? 'Low medicine supply' : 'Supply sufficient'}
          </div>
        </div>
      </div>

      {/* Patient Scope Filter + Tabs */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
        <div className="tabs-bar" style={{ marginBottom: 0, flex: '1 1 auto' }}>
          <button
            type="button"
            className={`tab-btn ${activeTab === 'upcoming' ? 'active' : ''}`}
            onClick={() => setActiveTab('upcoming')}
          >
            <Alarm size={16} /> Upcoming Reminders ({dashboard.upcoming_reminders.length})
          </button>
          <button
            type="button"
            className={`tab-btn ${activeTab === 'medicines' ? 'active' : ''}`}
            onClick={() => setActiveTab('medicines')}
          >
            <Pill size={16} /> My Medicines ({dashboard.medicines.length})
          </button>
          <button
            type="button"
            className={`tab-btn ${activeTab === 'history' ? 'active' : ''}`}
            onClick={() => setActiveTab('history')}
          >
            <CalendarCheck size={16} /> History &amp; Adherence
          </button>
          <button
            type="button"
            className={`tab-btn ${activeTab === 'notifications' ? 'active' : ''}`}
            onClick={() => setActiveTab('notifications')}
          >
            <BellRinging size={16} /> Notifications ({dashboard.notifications.filter(n => !n.is_read).length})
          </button>
        </div>

        <select
          value={filterPatientId}
          onChange={(e) => setFilterPatientId(e.target.value)}
          aria-label="Filter reminders by patient"
          style={{ width: 'auto', minWidth: '210px', padding: '9px 14px', fontSize: '13px' }}
        >
          <option value="">All Patients / Personal</option>
          {patients.map(pt => (
            <option key={pt.id} value={pt.id}>{pt.name} ({pt.uhid})</option>
          ))}
        </select>
      </div>

      {/* Due Now Banner */}
      {dueNowItems.length > 0 && (
        <div className="glass-panel" style={{
          padding: '16px 20px',
          borderColor: 'var(--warning-yellow)',
          background: 'rgba(255, 183, 0, 0.08)',
          display: 'flex',
          flexDirection: 'column',
          gap: '10px',
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: 'var(--warning-yellow)', fontWeight: 700, fontFamily: 'var(--font-heading)', fontSize: '13px', letterSpacing: '1px', textTransform: 'uppercase' }}>
            <BellRinging size={18} weight="fill" /> Medication Timing Alert — {dueNowItems.length} Dose{dueNowItems.length > 1 ? 's' : ''} Due Now
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            {dueNowItems.slice(0, 3).map(item => (
              <div key={item.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px', padding: '8px 12px', borderRadius: '6px', background: 'rgba(0,0,0,0.35)' }}>
                <div>
                  <strong style={{ color: '#fff' }}>{item.medicine_name}</strong>{' '}
                  <span style={{ color: 'var(--accent-cyan)', fontSize: '13px' }}>({item.dosage})</span>
                  <span style={{ color: 'var(--text-secondary)', fontSize: '12px', marginLeft: '10px' }}>
                    {item.scheduled_date} at {item.scheduled_time}
                    {item.patient_name ? ` • ${item.patient_name}` : ''}
                  </span>
                </div>
                <div style={{ display: 'flex', gap: '8px' }}>
                  <button
                    type="button"
                    className="btn-primary btn-sm"
                    disabled={markingId === item.id}
                    onClick={() => handleMarkStatus(item.id, 'taken')}
                  >
                    <CheckCircle size={14} weight="bold" /> Taken
                  </button>
                  <button
                    type="button"
                    className="btn-danger btn-sm"
                    disabled={markingId === item.id}
                    onClick={() => handleMarkStatus(item.id, 'missed')}
                  >
                    <XCircle size={14} weight="bold" /> Missed
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Refill Alerts Strip */}
      {dashboard.refill_reminders.length > 0 && (
        <div className="glass-panel" style={{
          padding: '16px 20px',
          borderColor: 'var(--danger-red)',
          background: 'rgba(255, 0, 60, 0.08)',
          display: 'flex',
          flexDirection: 'column',
          gap: '10px',
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: 'var(--danger-red)', fontWeight: 700, fontFamily: 'var(--font-heading)', fontSize: '13px', letterSpacing: '1px', textTransform: 'uppercase' }}>
            <Warning size={18} weight="fill" /> Low Supply Refill Reminders ({dashboard.refill_reminders.length})
          </div>
          {dashboard.refill_reminders.map(rf => (
            <div key={rf.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px', padding: '10px 12px', borderRadius: '6px', background: 'rgba(0,0,0,0.35)' }}>
              <div style={{ fontSize: '13px', color: '#fff' }}>
                <strong>{rf.medicine_name}</strong> ({rf.dosage}) —{' '}
                <span style={{ color: '#f87171', fontWeight: 600 }}>
                  {rf.remaining_quantity} {rf.form}(s) left
                </span>{' '}
                <span style={{ color: 'var(--text-muted)' }}>(threshold: {rf.threshold_quantity})</span>
                {rf.patient_name && <span style={{ color: 'var(--accent-cyan)', marginLeft: '8px' }}>• {rf.patient_name}</span>}
              </div>
              <div style={{ display: 'flex', gap: '8px' }}>
                <button
                  type="button"
                  className="btn-secondary btn-sm"
                  onClick={() => {
                    const medObj = dashboard.medicines.find(m => m.id === rf.medicine_id) || {
                      id: rf.medicine_id,
                      name: rf.medicine_name,
                      remaining_quantity: rf.remaining_quantity,
                      form: rf.form,
                    };
                    setRefillTarget(medObj);
                    setRefillQty('30');
                  }}
                >
                  <Package size={14} /> Refill Supply
                </button>
                <button
                  type="button"
                  className="btn-ghost btn-sm"
                  onClick={() => handleDismissRefill(rf.id)}
                >
                  Dismiss
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Main Tab Body */}
      {loading ? (
        <div className="grid-2">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="glass-panel" style={{ padding: '20px', display: 'flex', flexDirection: 'column', gap: '10px' }}>
              <div className="skeleton skeleton-title" style={{ width: '50%' }} />
              <div className="skeleton skeleton-text" style={{ width: '80%' }} />
              <div className="skeleton skeleton-text" style={{ width: '60%' }} />
            </div>
          ))}
        </div>
      ) : error ? (
        <div className="glass-panel">
          <div className="error-state">
            <div className="error-state-icon"><WarningCircle size={24} /></div>
            <h3>Unable to load reminders</h3>
            <p>{error}</p>
            <button className="btn-secondary" onClick={() => loadDashboard()}>Retry</button>
          </div>
        </div>
      ) : (
        <>
          {/* TAB 1: UPCOMING REMINDERS */}
          {activeTab === 'upcoming' && (
            dashboard.upcoming_reminders.length === 0 ? (
              <div className="glass-panel">
                <div className="empty-state">
                  <div className="empty-state-icon"><Alarm size={30} /></div>
                  <h3>No upcoming medication reminders</h3>
                  <p>Add a medicine with its dosage, dates, and timings to automatically generate scheduled reminders.</p>
                  <button type="button" className="btn-primary btn-sm" onClick={openAddModal}>
                    <Plus size={14} /> Add Medicine Reminder
                  </button>
                </div>
              </div>
            ) : (
              <div className="grid-2">
                {dashboard.upcoming_reminders.map((r) => (
                  <div
                    key={r.id}
                    className="glass-panel"
                    style={{
                      padding: '20px',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '12px',
                      borderLeft: `3px solid ${
                        r.due_state === 'overdue' ? 'var(--danger-red)'
                          : r.due_state === 'due_soon' ? 'var(--warning-yellow)'
                          : 'var(--accent-cyan)'
                      }`,
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '10px' }}>
                      <div>
                        <h3 style={{ margin: 0, fontSize: '16px', fontWeight: 700, color: 'var(--text-primary)' }}>
                          {r.medicine_name}
                        </h3>
                        <div style={{ fontSize: '13px', color: 'var(--accent-cyan)', marginTop: '2px' }}>
                          {r.dosage} • {r.form}
                        </div>
                      </div>
                      {getDueBadge(r.due_state)}
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: '14px', flexWrap: 'wrap', fontSize: '13px', color: 'var(--text-secondary)' }}>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', color: '#fff', fontWeight: 600 }}>
                        <Clock size={15} color="var(--accent-cyan)" /> {r.scheduled_date} at {r.scheduled_time}
                      </span>
                      <span>• {formatFrequency(r.frequency)}</span>
                      {r.patient_name && <span style={{ color: 'var(--accent-cyan)' }}>• Patient: {r.patient_name}</span>}
                    </div>

                    {r.instructions && (
                      <div style={{ fontSize: '12px', color: 'var(--text-secondary)' }}>
                        Instructions: {r.instructions}
                      </div>
                    )}

                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '12px', color: r.is_low_stock ? '#f87171' : 'var(--text-muted)' }}>
                      <span>Remaining supply: <strong>{r.remaining_quantity}</strong> {r.form}(s)</span>
                      {r.is_low_stock && <span className="badge badge-danger">Low Stock</span>}
                    </div>

                    <div style={{ display: 'flex', gap: '10px', marginTop: 'auto', paddingTop: '8px', borderTop: '1px solid rgba(255,255,255,0.06)' }}>
                      <button
                        type="button"
                        className="btn-primary btn-sm"
                        style={{ flex: 1, justifyContent: 'center' }}
                        disabled={markingId === r.id}
                        onClick={() => handleMarkStatus(r.id, 'taken')}
                      >
                        <CheckCircle size={15} weight="bold" /> Mark Taken
                      </button>
                      <button
                        type="button"
                        className="btn-danger btn-sm"
                        style={{ flex: 1, justifyContent: 'center' }}
                        disabled={markingId === r.id}
                        onClick={() => handleMarkStatus(r.id, 'missed')}
                      >
                        <XCircle size={15} weight="bold" /> Mark Missed
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )
          )}

          {/* TAB 2: MY MEDICINES & SCHEDULES */}
          {activeTab === 'medicines' && (
            dashboard.medicines.length === 0 ? (
              <div className="glass-panel">
                <div className="empty-state">
                  <div className="empty-state-icon"><Pill size={30} /></div>
                  <h3>No medicines added yet</h3>
                  <p>Manually configure your medicines, dosage, schedule dates, and daily timings.</p>
                  <button type="button" className="btn-primary btn-sm" onClick={openAddModal}>
                    <Plus size={14} /> Add First Medicine
                  </button>
                </div>
              </div>
            ) : (
              <div className="grid-2">
                {dashboard.medicines.map((med) => {
                  const pctStock = med.total_quantity > 0
                    ? Math.min(100, Math.round((med.remaining_quantity / med.total_quantity) * 100))
                    : 0;
                  return (
                    <div key={med.id} className="glass-panel" style={{ padding: '20px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '10px' }}>
                        <div>
                          <h3 style={{ margin: 0, fontSize: '16px', fontWeight: 700, color: '#fff' }}>{med.name}</h3>
                          <div style={{ fontSize: '13px', color: 'var(--accent-cyan)', marginTop: '2px' }}>
                            {med.dosage} • {med.form}
                            {med.patient_name ? ` • ${med.patient_name}` : ''}
                          </div>
                        </div>
                        {med.adherence_percentage !== null && med.adherence_percentage !== undefined ? (
                          <span className={`badge ${med.adherence_percentage >= 85 ? 'badge-success' : med.adherence_percentage >= 65 ? 'badge-warning' : 'badge-danger'}`}>
                            {med.adherence_percentage}% Adherence
                          </span>
                        ) : (
                          <span className="badge badge-primary">Active</span>
                        )}
                      </div>

                      {med.schedule && (
                        <div style={{ padding: '10px 12px', borderRadius: '6px', background: 'rgba(0,0,0,0.35)', border: '1px solid var(--panel-border)', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                          <div style={{ fontSize: '12px', color: 'var(--text-secondary)', display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: '6px' }}>
                            <span><strong style={{ color: '#fff' }}>{formatFrequency(med.schedule.frequency)}</strong></span>
                            <span>{med.schedule.start_date} → {med.schedule.end_date}</span>
                          </div>
                          <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                            {(med.schedule.timings || []).map((t) => (
                              <span key={t} className="pill" style={{ fontSize: '11px', padding: '2px 10px' }}>
                                <Clock size={11} style={{ marginRight: '4px' }} /> {t}
                              </span>
                            ))}
                          </div>
                        </div>
                      )}

                      {/* Supply Indicator */}
                      <div>
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '12px', marginBottom: '6px' }}>
                          <span style={{ color: med.is_low_stock ? '#f87171' : 'var(--text-secondary)' }}>
                            Supply: <strong>{med.remaining_quantity}</strong> / {med.total_quantity} {med.form}(s)
                          </span>
                          <span style={{ color: 'var(--text-muted)' }}>Alert at ≤ {med.refill_threshold}</span>
                        </div>
                        <div style={{ height: '6px', borderRadius: '999px', background: 'rgba(255,255,255,0.08)', overflow: 'hidden' }}>
                          <div style={{
                            width: `${pctStock}%`,
                            height: '100%',
                            background: med.is_low_stock ? 'var(--danger-red)' : 'var(--success-green)',
                            transition: 'width 0.3s ease',
                          }} />
                        </div>
                      </div>

                      {med.instructions && (
                        <div style={{ fontSize: '12px', color: 'var(--text-secondary)' }}>
                          {med.instructions}
                        </div>
                      )}

                      <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginTop: 'auto', paddingTop: '8px', borderTop: '1px solid rgba(255,255,255,0.06)' }}>
                        <button type="button" className="btn-secondary btn-sm" onClick={() => { setRefillTarget(med); setRefillQty('30'); }}>
                          <Package size={14} /> Refill
                        </button>
                        <button type="button" className="btn-secondary btn-sm" onClick={() => openEditModal(med)}>
                          Edit Schedule
                        </button>
                        <button type="button" className="btn-danger btn-sm" style={{ marginLeft: 'auto' }} onClick={() => setDeleteTarget(med)}>
                          <Trash size={14} /> Delete
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )
          )}

          {/* TAB 3: HISTORY & ADHERENCE */}
          {activeTab === 'history' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
              {/* Per-medicine Adherence Breakdown */}
              {dashboard.adherence.per_medicine.length > 0 && (
                <div className="glass-panel" style={{ padding: '20px' }}>
                  <h3 style={{ fontSize: '15px', fontWeight: 700, marginBottom: '14px', color: 'var(--accent-cyan)', fontFamily: 'var(--font-heading)', textTransform: 'uppercase', letterSpacing: '1px' }}>
                    Adherence Breakdown by Medicine
                  </h3>
                  <div className="grid-3">
                    {dashboard.adherence.per_medicine.map((pm) => (
                      <div key={pm.medicine_id} style={{ padding: '14px', borderRadius: '8px', background: 'rgba(0,0,0,0.35)', border: '1px solid var(--panel-border)' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                          <div>
                            <div style={{ fontWeight: 600, fontSize: '14px', color: '#fff' }}>{pm.medicine_name}</div>
                            <div style={{ fontSize: '12px', color: 'var(--text-muted)' }}>{pm.dosage}</div>
                          </div>
                          <span style={{ fontSize: '18px', fontWeight: 700, color: getAdherenceColor(pm.adherence_percentage), fontFamily: 'var(--font-heading)' }}>
                            {pm.adherence_percentage !== null ? `${pm.adherence_percentage}%` : '—'}
                          </span>
                        </div>
                        <div style={{ fontSize: '12px', color: 'var(--text-secondary)', display: 'flex', gap: '12px' }}>
                          <span style={{ color: 'var(--success-green)' }}>Taken: {pm.taken_count}</span>
                          <span style={{ color: 'var(--danger-red)' }}>Missed: {pm.missed_count}</span>
                          <span>Pending: {pm.pending_count + pm.overdue_count}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* History Filters */}
              <div className="glass-panel" style={{ padding: '16px 20px', display: 'flex', gap: '12px', flexWrap: 'wrap', alignItems: 'center' }}>
                <select
                  value={historyFilterMed}
                  onChange={(e) => setHistoryFilterMed(e.target.value)}
                  style={{ flex: '1 1 200px' }}
                >
                  <option value="">All Medicines</option>
                  {dashboard.medicines.map(m => (
                    <option key={m.id} value={m.id}>{m.name} ({m.dosage})</option>
                  ))}
                </select>
                <select
                  value={historyFilterStatus}
                  onChange={(e) => setHistoryFilterStatus(e.target.value)}
                  style={{ flex: '0 1 160px' }}
                >
                  <option value="all">All Statuses</option>
                  <option value="taken">Taken</option>
                  <option value="missed">Missed</option>
                  <option value="pending">Pending</option>
                </select>
                <input
                  type="date"
                  value={historyDateFrom}
                  onChange={(e) => setHistoryDateFrom(e.target.value)}
                  style={{ width: 'auto' }}
                  aria-label="History from date"
                />
                <input
                  type="date"
                  value={historyDateTo}
                  onChange={(e) => setHistoryDateTo(e.target.value)}
                  style={{ width: 'auto' }}
                  aria-label="History to date"
                />
              </div>

              {historyLoading ? (
                <div className="glass-panel" style={{ padding: '32px', textAlign: 'center', color: 'var(--text-muted)' }}>
                  Loading medication history...
                </div>
              ) : historyItems.length === 0 ? (
                <div className="glass-panel">
                  <div className="empty-state">
                    <div className="empty-state-icon"><CalendarCheck size={28} /></div>
                    <h3>No medication history entries match your filters</h3>
                    <p>Logged Taken and Missed doses will appear here.</p>
                  </div>
                </div>
              ) : (
                <div className="table-wrapper">
                  <table>
                    <thead>
                      <tr>
                        <th>Scheduled Date &amp; Time</th>
                        <th>Medicine</th>
                        <th>Patient</th>
                        <th>Status</th>
                        <th>Logged At</th>
                        <th>Update</th>
                      </tr>
                    </thead>
                    <tbody>
                      {historyItems.map((h) => (
                        <tr key={h.id}>
                          <td>
                            <div style={{ fontWeight: 600 }}>{h.scheduled_date}</div>
                            <div style={{ fontSize: '12px', color: 'var(--accent-cyan)' }}>{h.scheduled_time}</div>
                          </td>
                          <td>
                            <div style={{ fontWeight: 600 }}>{h.medicine_name}</div>
                            <div style={{ fontSize: '12px', color: 'var(--text-muted)' }}>{h.dosage} • {h.form}</div>
                          </td>
                          <td>{h.patient_name || 'Personal'}</td>
                          <td>{getDueBadge(h.due_state)}</td>
                          <td style={{ fontSize: '12px', color: 'var(--text-secondary)' }}>
                            {h.taken_at ? formatDateTime(h.taken_at) : '—'}
                          </td>
                          <td>
                            <div style={{ display: 'flex', gap: '6px' }}>
                              {h.status !== 'taken' && (
                                <button
                                  type="button"
                                  className="btn-secondary btn-sm"
                                  disabled={markingId === h.id}
                                  onClick={() => handleMarkStatus(h.id, 'taken')}
                                >
                                  Taken
                                </button>
                              )}
                              {h.status !== 'missed' && (
                                <button
                                  type="button"
                                  className="btn-danger btn-sm"
                                  disabled={markingId === h.id}
                                  onClick={() => handleMarkStatus(h.id, 'missed')}
                                >
                                  Missed
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* TAB 4: REMINDER NOTIFICATIONS */}
          {activeTab === 'notifications' && (
            dashboard.notifications.length === 0 ? (
              <div className="glass-panel">
                <div className="empty-state">
                  <div className="empty-state-icon"><BellRinging size={28} /></div>
                  <h3>No medication notifications yet</h3>
                  <p>Timing reminders and low-supply refill alerts will appear here automatically.</p>
                  <button type="button" className="btn-secondary btn-sm" onClick={handleCheckNotificationsNow}>
                    <ArrowsClockwise size={14} /> Check Due Reminders Now
                  </button>
                </div>
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                {dashboard.notifications.map((n) => (
                  <div
                    key={n.id}
                    className="glass-panel"
                    style={{
                      padding: '16px 20px',
                      display: 'flex',
                      alignItems: 'flex-start',
                      gap: '14px',
                      borderLeft: n.title.toLowerCase().includes('refill')
                        ? '3px solid var(--danger-red)'
                        : '3px solid var(--accent-cyan)',
                    }}
                  >
                    <BellRinging
                      size={22}
                      weight="duotone"
                      color={n.title.toLowerCase().includes('refill') ? 'var(--danger-red)' : 'var(--accent-cyan)'}
                      style={{ flexShrink: 0, marginTop: '2px' }}
                    />
                    <div style={{ flex: 1 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                        <strong style={{ color: '#fff', fontSize: '14px' }}>{n.title}</strong>
                        <span style={{ fontSize: '11px', color: 'var(--text-muted)' }}>{formatDateTime(n.created_at)}</span>
                      </div>
                      <p style={{ margin: '4px 0 0', fontSize: '13px', color: 'var(--text-secondary)' }}>{n.message}</p>
                    </div>
                  </div>
                ))}
              </div>
            )
          )}
        </>
      )}

      {/* ADD / EDIT MEDICINE MODAL */}
      {showMedModal && (
        <div className="modal-backdrop" onClick={(e) => { if (e.target === e.currentTarget && !submittingMed) setShowMedModal(false); }}>
          <div className="modal" role="dialog" aria-modal="true" style={{ maxWidth: '640px' }}>
            <div className="modal-header">
              <h3 className="modal-title">{editingMed ? 'Edit Medicine Schedule' : 'Add Medicine & Reminder Schedule'}</h3>
              <button className="modal-close" onClick={() => setShowMedModal(false)} aria-label="Close">
                <X size={16} />
              </button>
            </div>

            <form onSubmit={handleSaveMedicine} noValidate style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
              {/* Medicine Name + autocomplete */}
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label htmlFor="med-name">Medicine Name <span className="required">*</span></label>
                <input
                  id="med-name"
                  type="text"
                  placeholder="e.g. Metformin, Amoxicillin, Paracetamol"
                  className={medErrors.name ? 'error' : ''}
                  value={medForm.name}
                  onChange={(e) => handleNameChange(e.target.value)}
                />
                {medErrors.name && <div className="field-error">{medErrors.name}</div>}
                {medSuggestions.length > 0 && (
                  <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginTop: '6px' }}>
                    {medSuggestions.map((s) => (
                      <button
                        key={s.id || s.generic_name}
                        type="button"
                        className="pill"
                        style={{ cursor: 'pointer', fontSize: '11px' }}
                        onClick={() => {
                          setMedForm(prev => ({
                            ...prev,
                            name: s.generic_name,
                            dosage: prev.dosage || s.default_dosage || '',
                          }));
                          setMedSuggestions([]);
                        }}
                      >
                        + {s.generic_name} ({s.default_dosage || 'Rx'})
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                <div className="form-group" style={{ marginBottom: 0 }}>
                  <label htmlFor="med-dosage">Dosage <span className="required">*</span></label>
                  <input
                    id="med-dosage"
                    type="text"
                    placeholder="e.g. 500mg, 1 tablet, 5ml"
                    className={medErrors.dosage ? 'error' : ''}
                    value={medForm.dosage}
                    onChange={(e) => {
                      setMedForm(prev => ({ ...prev, dosage: e.target.value }));
                      setMedErrors(prev => ({ ...prev, dosage: undefined }));
                    }}
                  />
                  {medErrors.dosage && <div className="field-error">{medErrors.dosage}</div>}
                </div>

                <div className="form-group" style={{ marginBottom: 0 }}>
                  <label htmlFor="med-form">Form</label>
                  <select
                    id="med-form"
                    value={medForm.form}
                    onChange={(e) => setMedForm(prev => ({ ...prev, form: e.target.value }))}
                  >
                    {FORM_OPTIONS.map(f => (
                      <option key={f} value={f}>{f.charAt(0).toUpperCase() + f.slice(1)}</option>
                    ))}
                  </select>
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                <div className="form-group" style={{ marginBottom: 0 }}>
                  <label htmlFor="med-patient">Patient (Optional)</label>
                  <select
                    id="med-patient"
                    value={medForm.patient_id}
                    onChange={(e) => setMedForm(prev => ({ ...prev, patient_id: e.target.value }))}
                  >
                    <option value="">Personal / Unassigned</option>
                    {patients.map(pt => (
                      <option key={pt.id} value={pt.id}>{pt.name} ({pt.uhid})</option>
                    ))}
                  </select>
                </div>

                <div className="form-group" style={{ marginBottom: 0 }}>
                  <label htmlFor="med-rx">Linked Prescription (Optional)</label>
                  <select
                    id="med-rx"
                    value={medForm.prescription_id}
                    onChange={(e) => setMedForm(prev => ({ ...prev, prescription_id: e.target.value }))}
                  >
                    <option value="">None</option>
                    {prescriptions.map(rx => (
                      <option key={rx.id} value={rx.id}>
                        {rx.patient_name} — {rx.doctor_name} ({rx.original_filename})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '12px' }}>
                <div className="form-group" style={{ marginBottom: 0 }}>
                  <label htmlFor="med-frequency">Frequency <span className="required">*</span></label>
                  <select
                    id="med-frequency"
                    value={medForm.frequency}
                    onChange={(e) => handleFrequencyChange(e.target.value)}
                  >
                    {FREQUENCY_OPTIONS.map(f => (
                      <option key={f.value} value={f.value}>{f.label}</option>
                    ))}
                  </select>
                </div>

                <div className="form-group" style={{ marginBottom: 0 }}>
                  <label htmlFor="med-start">Start Date <span className="required">*</span></label>
                  <input
                    id="med-start"
                    type="date"
                    className={medErrors.start_date ? 'error' : ''}
                    value={medForm.start_date}
                    onChange={(e) => setMedForm(prev => ({ ...prev, start_date: e.target.value }))}
                  />
                  {medErrors.start_date && <div className="field-error">{medErrors.start_date}</div>}
                </div>

                <div className="form-group" style={{ marginBottom: 0 }}>
                  <label htmlFor="med-end">End Date <span className="required">*</span></label>
                  <input
                    id="med-end"
                    type="date"
                    className={medErrors.end_date ? 'error' : ''}
                    value={medForm.end_date}
                    onChange={(e) => {
                      setMedForm(prev => ({ ...prev, end_date: e.target.value }));
                      setMedErrors(prev => ({ ...prev, end_date: undefined }));
                    }}
                  />
                  {medErrors.end_date && <div className="field-error">{medErrors.end_date}</div>}
                </div>
              </div>

              {/* Medication Timings */}
              <div className="form-group" style={{ marginBottom: 0 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <label>Medication Timings <span className="required">*</span></label>
                  <button type="button" className="btn-ghost btn-sm" style={{ padding: '2px 8px', fontSize: '11px' }} onClick={addTimingSlot}>
                    <Plus size={12} /> Add Time Slot
                  </button>
                </div>
                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                  {medForm.timings.map((t, idx) => (
                    <div key={idx} style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                      <input
                        type="time"
                        value={t}
                        onChange={(e) => handleTimingChange(idx, e.target.value)}
                        style={{ width: '135px', padding: '8px 10px' }}
                        aria-label={`Medication timing ${idx + 1}`}
                      />
                      {medForm.timings.length > 1 && (
                        <button type="button" className="btn-icon" style={{ width: '32px', height: '32px' }} onClick={() => removeTimingSlot(idx)} aria-label="Remove timing">
                          <X size={13} />
                        </button>
                      )}
                    </div>
                  ))}
                </div>
                {medErrors.timings && <div className="field-error">{medErrors.timings}</div>}
              </div>

              {/* Supply & Refill Settings */}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '10px' }}>
                <div className="form-group" style={{ marginBottom: 0 }}>
                  <label htmlFor="med-total">Total Supply</label>
                  <input
                    id="med-total"
                    type="number"
                    min="0"
                    value={medForm.total_quantity}
                    onChange={(e) => {
                      const val = e.target.value;
                      setMedForm(prev => ({
                        ...prev,
                        total_quantity: val,
                        remaining_quantity: editingMed ? prev.remaining_quantity : val,
                      }));
                    }}
                  />
                </div>
                <div className="form-group" style={{ marginBottom: 0 }}>
                  <label htmlFor="med-remaining">Remaining</label>
                  <input
                    id="med-remaining"
                    type="number"
                    min="0"
                    value={medForm.remaining_quantity}
                    onChange={(e) => setMedForm(prev => ({ ...prev, remaining_quantity: e.target.value }))}
                  />
                </div>
                <div className="form-group" style={{ marginBottom: 0 }}>
                  <label htmlFor="med-dose-qty">Per Dose</label>
                  <input
                    id="med-dose-qty"
                    type="number"
                    min="1"
                    value={medForm.dose_quantity}
                    onChange={(e) => setMedForm(prev => ({ ...prev, dose_quantity: e.target.value }))}
                  />
                </div>
                <div className="form-group" style={{ marginBottom: 0 }}>
                  <label htmlFor="med-threshold">Refill Alert ≤</label>
                  <input
                    id="med-threshold"
                    type="number"
                    min="0"
                    value={medForm.refill_threshold}
                    onChange={(e) => setMedForm(prev => ({ ...prev, refill_threshold: e.target.value }))}
                  />
                </div>
              </div>
              {medErrors.total_quantity && <div className="field-error">{medErrors.total_quantity}</div>}

              <div className="form-group" style={{ marginBottom: 0 }}>
                <label htmlFor="med-instructions">Instructions (Optional)</label>
                <input
                  id="med-instructions"
                  type="text"
                  placeholder="e.g. Take after breakfast with water"
                  value={medForm.instructions}
                  onChange={(e) => setMedForm(prev => ({ ...prev, instructions: e.target.value }))}
                />
              </div>

              <div className="modal-footer" style={{ marginTop: '8px' }}>
                <button type="button" className="btn-secondary" onClick={() => setShowMedModal(false)}>Cancel</button>
                <button type="submit" className="btn-primary" disabled={submittingMed}>
                  {submittingMed ? 'Saving...' : editingMed ? 'Save Changes' : 'Save & Generate Reminders'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* REFILL SUPPLY MODAL */}
      {refillTarget && (
        <div className="modal-backdrop" onClick={(e) => { if (e.target === e.currentTarget && !refilling) setRefillTarget(null); }}>
          <div className="modal confirm-dialog" role="dialog" aria-modal="true" style={{ textAlign: 'left' }}>
            <div className="modal-header">
              <h3 className="modal-title">Refill Medicine Supply</h3>
              <button className="modal-close" onClick={() => setRefillTarget(null)} aria-label="Close">
                <X size={16} />
              </button>
            </div>
            <form onSubmit={handleRefillSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
              <p style={{ fontSize: '13px', color: 'var(--text-secondary)', margin: 0 }}>
                Restocking <strong style={{ color: '#fff' }}>{refillTarget.name}</strong> (current balance:{' '}
                <strong>{refillTarget.remaining_quantity}</strong> {refillTarget.form}(s)).
              </p>
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label htmlFor="refill-qty">Quantity Added <span className="required">*</span></label>
                <input
                  id="refill-qty"
                  type="number"
                  min="1"
                  required
                  value={refillQty}
                  onChange={(e) => setRefillQty(e.target.value)}
                />
              </div>
              <div className="modal-footer" style={{ marginTop: '8px' }}>
                <button type="button" className="btn-secondary" onClick={() => setRefillTarget(null)}>Cancel</button>
                <button type="submit" className="btn-primary" disabled={refilling}>
                  {refilling ? 'Refilling...' : 'Confirm Refill'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* DELETE MEDICINE MODAL */}
      {deleteTarget && (
        <div className="modal-backdrop" onClick={(e) => { if (e.target === e.currentTarget && !deleting) setDeleteTarget(null); }}>
          <div className="modal confirm-dialog" role="dialog" aria-modal="true">
            <div className="confirm-icon"><Trash size={26} /></div>
            <h3 style={{ fontFamily: 'var(--font-heading)', marginBottom: '8px', color: '#fff' }}>
              Delete Medicine &amp; Schedule?
            </h3>
            <p style={{ fontSize: '13px', color: 'var(--text-secondary)', marginBottom: '20px' }}>
              Removing <strong>{deleteTarget.name} ({deleteTarget.dosage})</strong> will also delete its reminders, history, and refill alerts.
            </p>
            <div style={{ display: 'flex', justifyContent: 'center', gap: '12px' }}>
              <button type="button" className="btn-secondary" onClick={() => setDeleteTarget(null)} disabled={deleting}>Cancel</button>
              <button type="button" className="btn-danger" onClick={handleDeleteMedicine} disabled={deleting}>
                {deleting ? 'Deleting...' : 'Delete Medicine'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
