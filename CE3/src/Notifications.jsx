import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { io } from 'socket.io-client';
import { API_URL, apiRequest, isLoggedIn } from './services/api';
import Navbar from './components/Navbar';

const POLL_INTERVAL_MS = 30000;

const NotificationContext = createContext({
  notifications: [],
  unreadCount: 0,
  loading: false,
  error: '',
  refresh: async () => {},
  markRead: async () => {},
  markAllRead: async () => {},
});

export function NotificationProvider({ children }) {
  const [notifications, setNotifications] = useState([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const socketRef = useRef(null);

  const refresh = useCallback(async ({ limit = 20, silent = false } = {}) => {
    if (!isLoggedIn()) {
      setNotifications([]);
      setUnreadCount(0);
      setError('');
      setLoading(false);
      return;
    }

    if (!silent) setLoading(true);
    setError('');
    try {
      const [listRes, countRes] = await Promise.all([
        apiRequest(`/api/notifications?limit=${limit}`),
        apiRequest('/api/notifications/unread-count'),
      ]);
      const items = Array.isArray(listRes.data?.data) ? listRes.data.data : [];
      setNotifications(items);
      setUnreadCount(typeof countRes.data?.count === 'number' ? countRes.data.count : items.filter(n => !n.read).length);
    } catch (err) {
      setError(err?.message || 'Unable to load notifications.');
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  const pollUnreadCount = useCallback(async () => {
    if (!isLoggedIn()) return;
    try {
      const { data } = await apiRequest('/api/notifications/unread-count');
      if (typeof data?.count === 'number') {
        setUnreadCount(data.count);
      }
    } catch {
      // Keep previous count on transient poll errors
    }
  }, []);

  const markRead = useCallback(async (id) => {
    if (!id || !isLoggedIn()) return;
    let wasUnread = false;
    setNotifications(prev => prev.map(n => {
      if (n._id === id) {
        wasUnread = !n.read;
        return { ...n, read: true };
      }
      return n;
    }));
    if (wasUnread) {
      setUnreadCount(c => Math.max(0, c - 1));
    }
    try {
      await apiRequest(`/api/notifications/${id}/read`, { method: 'PUT' });
    } catch {
      pollUnreadCount();
    }
  }, [pollUnreadCount]);

  const markAllRead = useCallback(async () => {
    if (!isLoggedIn()) return;
    setNotifications(prev => prev.map(n => ({ ...n, read: true })));
    setUnreadCount(0);
    try {
      await apiRequest('/api/notifications/read-all', { method: 'PUT' });
    } catch (err) {
      setError(err?.message || 'Unable to mark notifications as read.');
      refresh({ silent: true });
    }
  }, [refresh]);

  useEffect(() => {
    if (!isLoggedIn()) return undefined;

    refresh();
    const timer = setInterval(pollUnreadCount, POLL_INTERVAL_MS);

    const token = localStorage.getItem('token');
    if (token) {
      const socketUrl = API_URL || window.location.origin;
      const socket = io(socketUrl, {
        auth: { token },
        transports: ['websocket', 'polling'],
      });
      socketRef.current = socket;

      socket.on('notification', (doc) => {
        if (!doc || !doc._id) return;
        setNotifications(prev => {
          const exists = prev.some(n => n._id === doc._id);
          const next = exists
            ? prev.map(n => (n._id === doc._id ? doc : n))
            : [doc, ...prev];
          return next.slice(0, 50);
        });
        pollUnreadCount();
      });
    }

    return () => {
      clearInterval(timer);
      if (socketRef.current) {
        socketRef.current.disconnect();
        socketRef.current = null;
      }
    };
  }, [refresh, pollUnreadCount]);

  return (
    <NotificationContext.Provider
      value={{
        notifications,
        unreadCount,
        loading,
        error,
        refresh,
        markRead,
        markAllRead,
      }}
    >
      {children}
    </NotificationContext.Provider>
  );
}

export function useNotifications() {
  return useContext(NotificationContext);
}

const TYPE_META = {
  booking: { icon: '📅', tone: 'blue' },
  booking_request: { icon: '📩', tone: 'blue' },
  booking_approved: { icon: '✅', tone: 'green' },
  booking_rejected: { icon: '❌', tone: 'red' },
  booking_cancelled: { icon: '🚫', tone: 'red' },
  booking_expired: { icon: '⌛', tone: 'amber' },
  confirmed: { icon: '✅', tone: 'green' },
  payment_received: { icon: '💳', tone: 'green' },
  payment_reminder: { icon: '⏰', tone: 'amber' },
  rental_ending: { icon: '⏳', tone: 'amber' },
  rental_ended: { icon: '📦', tone: 'blue' },
  extension_requested: { icon: '🗓️', tone: 'blue' },
  extension_approved: { icon: '✅', tone: 'green' },
  extension_declined: { icon: '❌', tone: 'red' },
  return_marked: { icon: '📬', tone: 'blue' },
  return_confirmed: { icon: '🎉', tone: 'green' },
  dispute: { icon: '⚠️', tone: 'red' },
  message: { icon: '💬', tone: 'blue' },
  message_received: { icon: '💬', tone: 'blue' },
  message_reply: { icon: '↩️', tone: 'blue' },
  review: { icon: '⭐', tone: 'amber' },
  expiring: { icon: '👑', tone: 'amber' },
  premium_expiring: { icon: '👑', tone: 'amber' },
  premium_expired: { icon: '👑', tone: 'red' },
  premium_renewed: { icon: '👑', tone: 'green' },
};

function formatTimeAgo(iso) {
  if (!iso) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (diffSec < 60) return 'Just now';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
}

export function NotificationItem({ notification, onClick }) {
  const meta = TYPE_META[notification.type] || TYPE_META.booking;
  const count = Number(notification.count) || 1;

  return (
    <button
      type="button"
      className={`rf-notif-dropdown-item${notification.read ? '' : ' unread'}`}
      onClick={() => onClick(notification)}
    >
      <span className={`rf-notif-type-icon rf-notif-tone--${meta.tone}`} aria-hidden="true">
        {meta.icon}
      </span>
      <span className="rf-notif-item-content">
        <span className="rf-notif-item-title">
          <strong>{notification.title}</strong>
          {count > 1 && <span className="rf-notif-count-pill">({count})</span>}
        </span>
        <span className="rf-notif-item-text">{notification.text}</span>
        <time className="rf-notif-item-time">{formatTimeAgo(notification.createdAt)}</time>
      </span>
      {!notification.read && <span className="rf-notif-unread-dot" aria-label="Unread" />}
    </button>
  );
}

export function NotificationBell({ onNavigate }) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef(null);
  const navigate = useNavigate();
  const { notifications, unreadCount, loading, error, refresh, markRead, markAllRead } = useNotifications();

  useEffect(() => {
    if (!open) return undefined;

    const handleOutside = (e) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target)) {
        setOpen(false);
      }
    };
    const handleKey = (e) => {
      if (e.key === 'Escape') setOpen(false);
    };

    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleKey);
    };
  }, [open]);

  const handleToggle = () => {
    const next = !open;
    setOpen(next);
    if (next) {
      refresh({ silent: notifications.length > 0 });
    }
  };

  const handleItemClick = async (notification) => {
    setOpen(false);
    if (!notification.read) {
      await markRead(notification._id);
    }
    if (onNavigate) onNavigate();
    navigate(notification.link || '/notifications');
  };

  const handleViewAll = () => {
    setOpen(false);
    if (onNavigate) onNavigate();
    navigate('/notifications');
  };

  const badgeText = unreadCount > 99 ? '99+' : String(unreadCount);

  return (
    <div className="rf-nav-notif-wrap" ref={wrapRef}>
      <button
        type="button"
        className="rf-nav-bell-btn"
        aria-label="Notifications"
        aria-haspopup="true"
        aria-expanded={open}
        onClick={handleToggle}
      >
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
          <path d="M13.73 21a2 2 0 0 1-3.46 0" />
        </svg>
        {unreadCount > 0 && <span className="rf-bell-badge">{badgeText}</span>}
      </button>

      {open && (
        <div className="rf-nav-notif-dropdown" role="dialog" aria-label="Notifications">
          <div className="rf-nav-notif-head">
            <h3>Notifications {unreadCount > 0 ? `(${unreadCount})` : ''}</h3>
            {unreadCount > 0 && (
              <button type="button" className="rf-nav-notif-markall" onClick={markAllRead}>
                Mark all as read
              </button>
            )}
          </div>

          <div className="rf-nav-notif-list">
            {loading && notifications.length === 0 ? (
              <p className="rf-nav-notif-state">Loading notifications…</p>
            ) : error && notifications.length === 0 ? (
              <div className="rf-nav-notif-state">
                <p>{error}</p>
                <button type="button" className="rf-nav-notif-retry" onClick={() => refresh()}>
                  Retry
                </button>
              </div>
            ) : notifications.length === 0 ? (
              <p className="rf-nav-notif-state">You're all caught up.</p>
            ) : (
              notifications.map(n => (
                <NotificationItem key={n._id} notification={n} onClick={handleItemClick} />
              ))
            )}
          </div>

          <button type="button" className="rf-nav-notif-viewall" onClick={handleViewAll}>
            View all
          </button>
        </div>
      )}
    </div>
  );
}

export default function Notifications() {
  const [filter, setFilter] = useState('all');
  const navigate = useNavigate();
  const { notifications, unreadCount, loading, error, refresh, markRead, markAllRead } = useNotifications();

  useEffect(() => {
    refresh({ limit: 50 });
  }, [refresh]);

  const visible = filter === 'unread'
    ? notifications.filter(n => !n.read)
    : notifications;

  const handleClick = async (notification) => {
    if (!notification.read) {
      await markRead(notification._id);
    }
    if (notification.link) {
      navigate(notification.link);
    }
  };

  return (
    <div className="rf-notifications-page">
      <Navbar />
      <main className="rf-notifications-main">
        <div className="rf-notifications-header">
          <div>
            <h1>Notifications</h1>
            <p className="rf-notifications-sub">
              {unreadCount > 0 ? `${unreadCount} unread notification${unreadCount === 1 ? '' : 's'}` : 'All caught up'}
            </p>
          </div>
          {unreadCount > 0 && (
            <button type="button" className="rf-notifications-markall" onClick={markAllRead}>
              Mark all as read
            </button>
          )}
        </div>

        <div className="rf-notifications-tabs" role="tablist" aria-label="Notification filter">
          <button
            type="button"
            role="tab"
            aria-selected={filter === 'all'}
            className={`rf-notifications-tab${filter === 'all' ? ' active' : ''}`}
            onClick={() => setFilter('all')}
          >
            All ({notifications.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={filter === 'unread'}
            className={`rf-notifications-tab${filter === 'unread' ? ' active' : ''}`}
            onClick={() => setFilter('unread')}
          >
            Unread ({unreadCount})
          </button>
        </div>

        <section className="rf-notifications-card">
          {loading && notifications.length === 0 ? (
            <p className="rf-nav-notif-state">Loading notifications…</p>
          ) : error && notifications.length === 0 ? (
            <div className="rf-nav-notif-state">
              <p>{error}</p>
              <button type="button" className="rf-nav-notif-retry" onClick={() => refresh({ limit: 50 })}>
                Retry
              </button>
            </div>
          ) : visible.length === 0 ? (
            <p className="rf-nav-notif-state">
              {filter === 'unread' ? 'No unread notifications.' : 'No notifications yet.'}
            </p>
          ) : (
            <div className="rf-notifications-list">
              {visible.map(n => (
                <NotificationItem key={n._id} notification={n} onClick={handleClick} />
              ))}
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
