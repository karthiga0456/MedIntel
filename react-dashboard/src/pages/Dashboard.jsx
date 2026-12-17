import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Users, Bell, Pill, Robot, Siren, MapPin,
  ArrowRight, TrendUp, CheckCircle, Warning,
  ChartPieSlice, ShieldCheck, FileText, Alarm, Clock, XCircle, Package,
} from '@phosphor-icons/react';
import { api } from '../services/api';
import { useAuth } from '../contexts/AuthContext';

function StatCard({ label, value, accent, icon: Icon, trend, trendLabel, loading }) {
  return (
    <div className="stat-card" style={{ '--stat-accent': accent }}>
      {Icon && (
        <div className="stat-icon">
          <Icon size={48} weight="fill" />
        </div>
      )}
      <div className="stat-label">{label}</div>
      {loading ? (
        <div className="skeleton skeleton-text lg" style={{ width: '60px', marginTop: '4px' }} />
      ) : (
        <div className="stat-value">{value}</div>
      )}
      {trendLabel && (
        <div className={'stat-trend ' + (trend || 'neutral')} style={{ marginTop: '8px' }}>
          {trend === 'up' && <TrendUp size={14} weight="bold" />}
          {trend === 'down' && <TrendUp size={14} weight="bold" style={{ transform: 'rotate(180deg)' }} />}
          <span>{trendLabel}</span>
        </div>
      )}
    </div>
  );
}

const QUICK_ACTIONS = [
  { label: 'Digital Prescriptions', desc: 'Upload, view, and manage patient prescriptions', to: '/dashboard/prescriptions', icon: FileText, color: 'var(--accent-cyan)' },
  { label: 'Medicine Reminders', desc: 'Track medication schedules, adherence & refills', to: '/dashboard/reminders', icon: Alarm, color: 'var(--success-green)' },
  { label: 'AI Health Assistant', desc: 'Ask medical questions, get health info', to: '/dashboard/assistant', icon: Robot, color: 'var(--accent-cyan)' },
  { label: 'Drug Interaction Check', desc: 'Check medicine safety and interactions', to: '/dashboard/medicines', icon: Pill, color: 'var(--accent-violet)' },
  { label: 'Find Nearby Hospitals', desc: 'Locate clinics and pharmacies near you', to: '/dashboard/nearby-hospitals', icon: MapPin, color: 'var(--success-green)' },
  { label: 'Notification Broadcasts', desc: 'System alerts and health advisories', to: '/dashboard/notifications', icon: Bell, color: 'var(--warning-yellow)' },
];

export default function Dashboard() {
  const navigate = useNavigate();
  const { currentUser } = useAuth();
  const isAdmin = currentUser?.role === 'admin';

  const [stats, setStats] = useState({ patients: null, notifications: null, systemOk: null });
  const [loadingStats, setLoadingStats] = useState(true);
  const [upcomingReminders, setUpcomingReminders] = useState([]);
  const [refillAlerts, setRefillAlerts] = useState([]);
  const [loadingReminders, setLoadingReminders] = useState(true);
  const [markingId, setMarkingId] = useState(null);

  const loadReminderWidget = async () => {
    try {
      setLoadingReminders(true);
      const res = await api.reminders.getDashboard();
      setUpcomingReminders((res?.upcoming_reminders || []).slice(0, 4));
      setRefillAlerts(res?.refill_reminders || []);
    } catch {
      // ignore if user session lacks token or backend unreachable
    } finally {
      setLoadingReminders(false);
    }
  };

  useEffect(() => {
    const loadStats = async () => {
      try {
        const [patientsRes, notifRes] = await Promise.allSettled([
          isAdmin ? api.patients.list({ size: 1 }) : Promise.resolve(null),
          api.notifications.list(),
        ]);
        setStats({
          patients: patientsRes.status === 'fulfilled' && patientsRes.value ? (patientsRes.value.total || 0) : null,
          notifications: notifRes.status === 'fulfilled' ? (notifRes.value?.unread_count || 0) : 0,
          systemOk: true,
        });
      } catch (_) {
        setStats(prev => ({ ...prev, systemOk: false }));
      } finally {
        setLoadingStats(false);
      }
    };
    loadStats();
    loadReminderWidget();
  }, [isAdmin]);

  const handleQuickDoseMark = async (entryId, status) => {
    try {
      setMarkingId(entryId);
      await api.reminders.markStatus(entryId, status);
      await loadReminderWidget();
    } catch {
      // handled gracefully
    } finally {
      setMarkingId(null);
    }
  };

  const hour = new Date().getHours();
  const greeting = hour < 12 ? 'GOOD MORNING' : hour < 17 ? 'GOOD AFTERNOON' : 'GOOD EVENING';
  const userName = currentUser?.email?.split('@')[0].toUpperCase() || 'USER';

  return (
    <div className="module-view">
      {/* Cyber Hero Section */}
      <div className="glass-panel" style={{ 
        padding: '60px 40px', 
        backgroundImage: `linear-gradient(90deg, rgba(5,7,13,0.95) 0%, rgba(13,17,28,0.7) 60%, rgba(0,240,255,0.1) 100%), url('/medical_ai.jpg')`, 
        backgroundSize: 'cover',
        backgroundPosition: 'center right',
        borderColor: 'rgba(0,240,255,0.3)',
        position: 'relative',
        overflow: 'hidden',
        boxShadow: '0 0 40px rgba(0,240,255,0.15)'
      }}>
        {/* Subtle animated visual element */}
        <div style={{ position: 'absolute', top: '10%', right: '2%', opacity: 0.2, pointerEvents: 'none', animation: 'spin 20s linear infinite' }}>
          <Robot size={320} color="rgba(0,240,255,0.2)" weight="thin" />
        </div>
        
        <div style={{ position: 'relative', zIndex: 1, maxWidth: '600px' }}>
          <h2 style={{ fontSize: '13px', fontWeight: 700, color: 'var(--accent-cyan)', letterSpacing: '2px', fontFamily: 'var(--font-heading)', marginBottom: '8px' }}>
            {greeting}, {userName}
          </h2>
          <h1 style={{ fontSize: '42px', fontWeight: 700, color: '#fff', letterSpacing: '1px', fontFamily: 'var(--font-heading)', marginBottom: '16px', lineHeight: 1.1 }}>
            NEXUS COMMAND CENTER
          </h1>
          <p className="subtitle" style={{ fontSize: '16px', maxWidth: '480px', marginBottom: '24px', letterSpacing: '0.5px' }}>
            Your AI-powered intelligence platform is running at optimal capacity. All systems are currently operational and monitoring data streams.
          </p>
          
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '32px' }}>
            <span className="dot pulse" style={{ backgroundColor: 'var(--success-green)', width: '10px', height: '10px' }} />
            <span style={{ fontSize: '13px', fontWeight: 700, color: 'var(--success-green)', letterSpacing: '1.5px', fontFamily: 'var(--font-heading)', textTransform: 'uppercase' }}>ALL SYSTEMS OPERATIONAL</span>
          </div>

          <div style={{ display: 'flex', gap: '16px', flexWrap: 'wrap' }}>
            {isAdmin ? (
              <>
                <button className="btn-primary" onClick={() => navigate('/dashboard/analytics')}>
                  <ChartPieSlice weight="bold" size={18} /> View Analytics
                </button>
                <button className="btn-secondary" onClick={() => navigate('/dashboard/patients')}>
                  Explore Data
                </button>
              </>
            ) : (
              <>
                <button className="btn-primary" onClick={() => navigate('/dashboard/assistant')}>
                  <Robot weight="bold" size={18} /> Launch AI Assistant
                </button>
                <button className="btn-secondary" onClick={() => navigate('/dashboard/medicines')}>
                  Explore Formulary
                </button>
              </>
            )}
          </div>
        </div>
      </div>

      {/* KPI Cards */}
      <div className="grid-kpi">
        {isAdmin && (
          <StatCard
            label="Registry Size"
            value={stats.patients !== null ? stats.patients.toLocaleString() : '—'}
            accent="var(--accent-cyan)"
            icon={Users}
            loading={loadingStats}
            trendLabel="Targeting stability"
            trend="neutral"
          />
        )}
        <StatCard
          label="Active Alerts"
          value={stats.notifications !== null ? stats.notifications : '—'}
          accent={stats.notifications > 0 ? 'var(--danger-red)' : 'var(--success-green)'}
          icon={Bell}
          loading={loadingStats}
          trendLabel={stats.notifications > 0 ? 'Priority review' : 'Systems nominal'}
          trend={stats.notifications > 0 ? 'down' : 'up'}
        />
        <StatCard
          label="Neural Core"
          value="Online"
          accent="var(--accent-violet)"
          icon={Robot}
          loading={false}
          trendLabel="LLaMA3-70b Active"
          trend="neutral"
        />
        <StatCard
          label="Clearance"
          value={isAdmin ? 'Lvl-5' : 'Lvl-1'}
          accent="var(--warning-yellow)"
          icon={isAdmin ? ShieldCheck : CheckCircle}
          loading={false}
          trendLabel={isAdmin ? 'Full access granted' : 'Standard protocols'}
          trend="neutral"
        />
      </div>

      {/* Upcoming Medication Reminders Widget */}
      <div className="glass-panel" style={{ padding: '24px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', flexWrap: 'wrap', gap: '12px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <Alarm size={20} color="var(--accent-cyan)" weight="duotone" />
            <h3 style={{ margin: 0, fontSize: '14px', fontWeight: 700, color: 'var(--accent-cyan)', fontFamily: 'var(--font-heading)', letterSpacing: '1.5px', textTransform: 'uppercase' }}>
              Upcoming Medication Reminders
            </h3>
            {refillAlerts.length > 0 && (
              <span className="badge badge-danger">
                <Package size={12} /> {refillAlerts.length} Refill Alert{refillAlerts.length > 1 ? 's' : ''}
              </span>
            )}
          </div>
          <button className="btn-secondary btn-sm" onClick={() => navigate('/dashboard/reminders')}>
            Manage Reminders <ArrowRight size={14} />
          </button>
        </div>

        {loadingReminders ? (
          <div className="grid-2">
            <div className="skeleton skeleton-card" style={{ height: '84px' }} />
            <div className="skeleton skeleton-card" style={{ height: '84px' }} />
          </div>
        ) : upcomingReminders.length === 0 ? (
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px', padding: '14px 16px', background: 'rgba(0,0,0,0.3)', borderRadius: '8px', border: '1px solid var(--panel-border)' }}>
            <span style={{ fontSize: '13px', color: 'var(--text-secondary)' }}>
              No upcoming medication doses scheduled yet. Add medicines and timings to receive reminders.
            </span>
            <button className="btn-primary btn-sm" onClick={() => navigate('/dashboard/reminders')}>
              Configure Schedule
            </button>
          </div>
        ) : (
          <div className="grid-2">
            {upcomingReminders.map(rem => (
              <div
                key={rem.id}
                style={{
                  padding: '14px 16px',
                  borderRadius: '8px',
                  background: 'rgba(0,0,0,0.35)',
                  border: '1px solid var(--panel-border)',
                  borderLeft: `3px solid ${rem.due_state === 'overdue' ? 'var(--danger-red)' : rem.due_state === 'due_soon' ? 'var(--warning-yellow)' : 'var(--accent-cyan)'}`,
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: '12px',
                  flexWrap: 'wrap',
                }}
              >
                <div>
                  <div style={{ fontWeight: 700, color: '#fff', fontSize: '14px' }}>
                    {rem.medicine_name} <span style={{ color: 'var(--accent-cyan)', fontWeight: 500 }}>({rem.dosage})</span>
                  </div>
                  <div style={{ fontSize: '12px', color: 'var(--text-secondary)', display: 'flex', alignItems: 'center', gap: '6px', marginTop: '4px' }}>
                    <Clock size={13} color="var(--accent-cyan)" />
                    <span>{rem.scheduled_date} • {rem.scheduled_time}</span>
                    {rem.patient_name && <span>• {rem.patient_name}</span>}
                  </div>
                </div>
                <div style={{ display: 'flex', gap: '6px' }}>
                  <button
                    type="button"
                    className="btn-primary btn-sm"
                    disabled={markingId === rem.id}
                    onClick={() => handleQuickDoseMark(rem.id, 'taken')}
                  >
                    <CheckCircle size={13} /> Taken
                  </button>
                  <button
                    type="button"
                    className="btn-danger btn-sm"
                    disabled={markingId === rem.id}
                    onClick={() => handleQuickDoseMark(rem.id, 'missed')}
                  >
                    <XCircle size={13} /> Missed
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Quick Actions */}
      <div>
        <h3 style={{ fontSize: '12px', fontWeight: 700, marginBottom: '16px', color: 'var(--accent-cyan)', fontFamily: 'var(--font-heading)', letterSpacing: '2px', textTransform: 'uppercase' }}>
          Available Modules
        </h3>
        <div className="grid-2">
          {QUICK_ACTIONS.map(action => (
            <div
              key={action.to}
              className="glass-panel card-interactive"
              style={{ padding: '20px 24px', cursor: 'pointer', borderLeft: '3px solid ' + action.color }}
              onClick={() => navigate(action.to)}
              role="button"
              tabIndex={0}
              onKeyDown={e => e.key === 'Enter' && navigate(action.to)}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
                <div style={{
                  width: '46px', height: '46px', borderRadius: '4px',
                  background: 'rgba(0,0,0,0.4)',
                  border: '1px solid ' + action.color,
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                  flexShrink: 0,
                  boxShadow: 'inset 0 0 10px ' + action.color + '40'
                }}>
                  <action.icon size={22} color={action.color} weight="duotone" />
                </div>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontWeight: 700, fontSize: '15px', color: '#fff', marginBottom: '4px', fontFamily: 'var(--font-heading)', letterSpacing: '0.5px' }}>
                    {action.label}
                  </div>
                  <div style={{ fontSize: '13px', color: 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {action.desc}
                  </div>
                </div>
                <ArrowRight size={18} color="var(--accent-cyan)" style={{ flexShrink: 0 }} />
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
