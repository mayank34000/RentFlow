
import React, { useState, useEffect, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import { io } from 'socket.io-client';
import '../../css/index.css';
import './styles/chat.css';
import { useTheme, useScrollHide } from './useNavbarBehavior';
import Navbar from './components/Navbar';
import { useChatMessages, useMessageDraft } from './useChatMessages';
import { apiRequest, API_URL } from './services/api';

// ============================================================================
// CHAT UI COMPONENT
// ============================================================================

const rentalDate = new Intl.DateTimeFormat('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric'
});

function RentalDetails({ conversation }) {
    const booking = conversation.booking;
    const details = conversation.rentalSummary || booking;

    if (!details) {
        return (
            <div className="chat-rental-details">
                Rental details unavailable
            </div>
        );
    }

    const title = details.itemTitle || booking?.listing?.title;
    const bookingId = booking?._id ||
        (typeof booking === 'string' ? booking : '');

    const fallback = bookingId
        ? `Booking #${bookingId.slice(-6)}`
        : 'Rental item unavailable';

    const start = details.startDate
        ? new Date(details.startDate)
        : null;

    const end = details.endDate
        ? new Date(details.endDate)
        : null;

    const hasStart = start && !Number.isNaN(start.getTime());
    const hasEnd = end && !Number.isNaN(end.getTime());

    let dates = 'Dates unavailable';

    if (hasStart && hasEnd && start <= end) {
        dates = rentalDate.formatRange(start, end);
    } else if (hasStart && !hasEnd) {
        dates = `From ${rentalDate.format(start)}`;
    } else if (hasEnd && !hasStart) {
        dates = `Until ${rentalDate.format(end)}`;
    }

    return (
        <div className="chat-rental-details">
            {title || fallback} · {dates}
        </div>
    );
}

export default function Chat() {

    // Shared navbar hooks
    useTheme();
    const scrollState = useScrollHide();

    // Authentication state
    const [isLoggedIn, setIsLoggedIn] = useState(false);
    const [currentUser, setCurrentUser] = useState(null);
    const [showProfileMenu, setShowProfileMenu] = useState(false);

    // Chat API and Socket state
    const [socket, setSocket] = useState(null);
    const [conversations, setConversations] = useState([]);

    // Archive state
    const [showArchived, setShowArchived] = useState(false);
    const [archivePending, setArchivePending] = useState(false);

    const visibleConversations = conversations.filter(
        conv => Boolean(conv.archived) === showArchived
    );

    const [searchParams, setSearchParams] = useSearchParams();

    const requestedId = searchParams.get('conversation');

    const activeConversation = conversations.find(
        conv => conv._id === requestedId
    );

    const activeId = activeConversation?._id;

    const {
        messages,
        addMessages,
        setHistory
    } = useChatMessages(activeId);

    const {
        draft: inputText,
        setDraft: setInputText,
        sendDraft,
        sending,
        sendError
    } = useMessageDraft(activeId);

    const receivedIds = useRef(new Set());

    // UI states
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState(null);
    const [connectionId, setConnectionId] = useState(null);
    const [httpFallback, setHttpFallback] = useState(false);
    const [joinedId, setJoinedId] = useState(null);
    const [joinError, setJoinError] = useState('');
    const [joinAttempt, setJoinAttempt] = useState(0);

    const roomReady = Boolean(
        socket?.connected &&
        socket.id === connectionId &&
        activeId &&
        joinedId === activeId
    );

    const canSend =
        roomReady || (httpFallback && !socket?.connected);

    const [typingUsers, setTypingUsers] = useState({});

    const messagesEndRef = useRef(null);
    const typingTimeoutRef = useRef(null);

    // Current user identity
    const currentUserId = currentUser
        ? String(currentUser._id || currentUser.id)
        : '';

    // Select the correct tab when opening a direct conversation link
    useEffect(() => {
        if (activeConversation) {
            setShowArchived(Boolean(activeConversation.archived));
        }
    }, [activeId, activeConversation?.archived]);

    // Archive or restore using the existing chat API
    const handleArchiveConversation = async () => {
        if (!activeConversation || archivePending) return;

        const conversationId = activeConversation._id;
        const archived = !Boolean(activeConversation.archived);

        setArchivePending(true);

        try {
            const { data } = await apiRequest(
                `/api/chat/conversations/${conversationId}/archive`,
                {
                    method: 'PUT',
                    body: { archived }
                }
            );

            if (!data?.success) {
                throw new Error(
                    data?.message || 'Unable to update conversation.'
                );
            }

            setConversations(prev =>
                prev.map(conv =>
                    conv._id === conversationId
                        ? { ...conv, archived }
                        : conv
                )
            );

            setSearchParams(prev => {
                const next = new URLSearchParams(prev);

                if (next.get('conversation') === conversationId) {
                    next.delete('conversation');
                }

                return next;
            }, { replace: true });

        } catch (err) {
            alert(err.message || 'Unable to update conversation.');
        } finally {
            setArchivePending(false);
        }
    };

    // Helpers
    const formatTime = (dateString) => {
        if (!dateString) return '';

        const d = new Date(dateString);

        return d.toLocaleTimeString('en-IN', {
            hour: '2-digit',
            minute: '2-digit'
        });
    };

    const scrollToBottom = () => {
        messagesEndRef.current?.scrollIntoView({
            behavior: 'smooth'
        });
    };

    // Authentication and existing conversation fetching
    useEffect(() => {
        const token = localStorage.getItem('token');
        const storedUser = localStorage.getItem('user');

        if (!token || !storedUser) {
            setError(
                'Authentication required. Please log in to access chat.'
            );
            setLoading(false);
            return;
        }

        setIsLoggedIn(true);

        try {
            setCurrentUser(JSON.parse(storedUser));
        } catch (_e) {}

        const fetchConversations = async () => {
            try {
                const { data: responseData } = await apiRequest(
                    '/api/chat/conversations'
                );

                if (responseData?.success) {
                    setConversations(responseData.data);
                } else {
                    setError(
                        responseData?.message ||
                        'Failed to load conversations.'
                    );
                }

            } catch (err) {
                if (
                    err.name === 'TypeError' &&
                    err.message.includes('fetch')
                ) {
                    setError(
                        'Cannot reach the server. Please try again.'
                    );
                } else if (err.status === 401) {
                    setError(
                        'Authentication required. Please log in to access chat.'
                    );
                } else {
                    setError(
                        err.message || 'Failed to load conversations.'
                    );
                }
            } finally {
                setLoading(false);
            }
        };

        fetchConversations();
    }, []);

    // Existing Socket.IO initialization
    useEffect(() => {
        const token = localStorage.getItem('token');

        if (!token || !currentUserId) return;

        const client = io(
            API_URL || window.location.origin,
            { auth: { token } }
        );

        client.on('connect', () => {
            setHttpFallback(false);
            setConnectionId(client.id);
        });

        client.on('disconnect', () => {
            setJoinedId(null);
            setConnectionId(null);
            setJoinError('');
            setTypingUsers({});
        });

        client.on('connect_error', () => {
            setHttpFallback(true);
        });

        setSocket(client);

        return () => {
            client.off();
            client.disconnect();
        };

    }, [currentUserId]);

    // Join the existing conversation room
    useEffect(() => {
        setJoinedId(null);
        setJoinError('');

        if (!activeId || !connectionId || !socket?.connected) {
            return;
        }

        let selected = true;

        socket.timeout(10000).emit(
            'join_conversation',
            { conversationId: activeId },
            (err, reply) => {

                if (!selected || socket.id !== connectionId) {
                    return;
                }

                if (
                    err ||
                    !reply?.success ||
                    reply.conversationId !== activeId
                ) {
                    setJoinError(
                        reply?.message ||
                        'Could not join this conversation.'
                    );
                    return;
                }

                setJoinedId(activeId);

                socket.emit(
                    'mark_read',
                    { conversationId: activeId },
                    result => {
                        if (selected && result?.success) {
                            setConversations(prev =>
                                prev.map(conv =>
                                    conv._id === activeId
                                        ? { ...conv, unreadCount: 0 }
                                        : conv
                                )
                            );
                        }
                    }
                );
            }
        );

        return () => {
            selected = false;
        };

    }, [socket, connectionId, activeId, joinAttempt]);

    // Existing message and typing listeners
    useEffect(() => {
        if (!socket) return;

        const onMessage = payload => {
            const id = payload.conversation;

            if (
                !id ||
                !payload._id ||
                receivedIds.current.has(payload._id)
            ) {
                return;
            }

            receivedIds.current.add(payload._id);

            const incoming =
                String(payload.sender) !== currentUserId;

            const isOpen = id === activeId;

            if (isOpen) {
                addMessages(id, [payload]);

                if (incoming) {
                    socket.emit('mark_read', {
                        conversationId: id
                    });
                }
            }

            setConversations(prev =>
                prev.map(conv => {

                    if (
                        conv._id !== id ||
                        conv.lastMessage?._id === payload._id
                    ) {
                        return conv;
                    }

                    const latest =
                        !conv.lastMessageAt ||
                        payload.createdAt >= conv.lastMessageAt;

                    return {
                        ...conv,
                        lastMessage: latest
                            ? payload
                            : conv.lastMessage,

                        lastMessageAt: latest
                            ? payload.createdAt
                            : conv.lastMessageAt,

                        unreadCount:
                            (conv.unreadCount || 0) +
                            (incoming && !isOpen ? 1 : 0)
                    };
                })
            );
        };

        const onMessagesRead = ({
            conversationId,
            userId,
            readAt
        }) => {

            if (userId === currentUserId) return;

            setHistory(prev => {
                if (!prev[conversationId]) return prev;

                const updated = prev[conversationId].map(msg =>
                    String(msg.sender) === currentUserId &&
                    !msg.readAt &&
                    msg.createdAt <= readAt
                        ? { ...msg, readAt }
                        : msg
                );

                return {
                    ...prev,
                    [conversationId]: updated
                };
            });
        };

        const onTypingStart = ({
            conversationId,
            userId
        }) => {
            setTypingUsers(prev => ({
                ...prev,
                [`${conversationId}_${userId}`]: true
            }));
        };

        const onTypingStop = ({
            conversationId,
            userId
        }) => {
            setTypingUsers(prev => {
                const next = { ...prev };

                delete next[`${conversationId}_${userId}`];

                return next;
            });
        };

        socket.on('message', onMessage);
        socket.on('messages_read', onMessagesRead);
        socket.on('typing_start', onTypingStart);
        socket.on('typing_stop', onTypingStop);

        return () => {
            socket.off('message', onMessage);
            socket.off('messages_read', onMessagesRead);
            socket.off('typing_start', onTypingStart);
            socket.off('typing_stop', onTypingStop);
        };

    }, [socket, activeId, currentUserId]);

    // Fetch messages from the existing MongoDB chat API
    useEffect(() => {
        if (!activeId) return;

        let selected = true;
        let loadingHistory = false;

        const loadHistory = async () => {
            if (loadingHistory) return;

            loadingHistory = true;

            try {
                const { data } = await apiRequest(
                    `/api/chat/conversations/${activeId}/messages`
                );

                if (selected && data?.success) {
                    addMessages(activeId, data.data);
                }

            } catch (err) {
                if (selected) {
                    console.error(
                        'Failed to load messages:',
                        err
                    );
                }
            } finally {
                loadingHistory = false;
            }
        };

        loadHistory();

        const interval = !connectionId
            ? setInterval(loadHistory, 5000)
            : null;

        return () => {
            selected = false;
            clearInterval(interval);
        };

    }, [activeId, connectionId]);

    useEffect(() => {
        scrollToBottom();
    }, [messages]);

    // Sending and typing
    useEffect(() => {
        return () => {
            if (typingTimeoutRef.current) {
                clearTimeout(typingTimeoutRef.current);
                typingTimeoutRef.current = null;

                if (
                    socket?.connected &&
                    socket.id === connectionId
                ) {
                    socket.emit('typing_stop', {
                        conversationId: activeId
                    });
                }
            }
        };
    }, [socket, activeId, connectionId]);

    const handleTextChange = (e) => {
        setInputText(e.target.value);

        if (!roomReady || socket.id !== connectionId) {
            return;
        }

        if (!typingTimeoutRef.current) {
            socket.emit('typing_start', {
                conversationId: activeId
            });
        }

        clearTimeout(typingTimeoutRef.current);

        typingTimeoutRef.current = setTimeout(() => {
            typingTimeoutRef.current = null;

            if (
                socket.connected &&
                socket.id === connectionId
            ) {
                socket.emit('typing_stop', {
                    conversationId: activeId
                });
            }
        }, 1500);
    };

    // Send messages using the existing chat system
    const sendMessage = async (e) => {
        e.preventDefault();

        if (!canSend) return;

        if (typingTimeoutRef.current && socket?.connected) {
            clearTimeout(typingTimeoutRef.current);
            typingTimeoutRef.current = null;

            socket.emit('typing_stop', {
                conversationId: activeConversation._id
            });
        }

        await sendDraft(async payload => {

            if (socket?.connected) {

                if (!roomReady || socket.id !== connectionId) {
                    throw new Error(
                        'Wait for the chat to reconnect.'
                    );
                }

                return socket.timeout(10000).emitWithAck(
                    'send_message',
                    {
                        conversationId: activeId,
                        ...payload
                    }
                );
            }

            if (!httpFallback) {
                throw new Error(
                    'Wait for the chat to reconnect.'
                );
            }

            const { data } = await apiRequest(
                `/api/chat/conversations/${activeId}/messages`,
                {
                    method: 'POST',
                    body: payload
                }
            );

            return data;

        }, saved => {

            addMessages(activeId, [saved]);

            setConversations(prev =>
                prev.map(conv =>
                    conv._id === activeId &&
                    (
                        !conv.lastMessageAt ||
                        saved.createdAt >= conv.lastMessageAt
                    )
                        ? {
                            ...conv,
                            lastMessage: saved,
                            lastMessageAt: saved.createdAt
                        }
                        : conv
                )
            );
        });
    };

    // Derived display values
    const firstName = currentUser
        ? (
            currentUser.name ||
            currentUser.username ||
            currentUser.userfname ||
            'User'
        ).split(' ')[0]
        : 'User';

    const savedImage = currentUser
        ? (
            localStorage.getItem('profileImage') ||
            '../assets/profile.png'
        )
        : '../assets/profile.png';

    // ========================================================================
    // RETURN RENDER
    // ========================================================================

    return (
        <>
            <video
                className="bg-video"
                autoPlay
                muted
                loop
                playsInline
            >
                <source
                    src="../../assets/video.mp4"
                    type="video/mp4"
                />
            </video>

            <div
                className="overlay"
                style={{ opacity: 0.85 }}
            />

            <div
                className="page-wrapper"
                onClick={() => setShowProfileMenu(false)}
            >

                <Navbar />

                <div className="chat-container">

                    {/* Sidebar */}
                    <div className="chat-sidebar">

                        <div className="chat-sidebar-header">
                            Messages
                        </div>

                        {/* Inbox and Archived tabs */}
                        <div style={{
                            display: 'flex',
                            gap: '8px',
                            padding: '12px'
                        }}>

                            <button
                                type="button"
                                onClick={() => {
                                    setShowArchived(false);
                                    setSearchParams(
                                        {},
                                        { replace: true }
                                    );
                                }}
                                style={{
                                    flex: 1,
                                    padding: '10px',
                                    borderRadius: '8px',
                                    border: 'none',
                                    cursor: 'pointer',
                                    background: !showArchived
                                        ? '#2563eb'
                                        : '#334155',
                                    color: '#fff'
                                }}
                            >
                                Inbox
                            </button>

                            <button
                                type="button"
                                onClick={() => {
                                    setShowArchived(true);
                                    setSearchParams(
                                        {},
                                        { replace: true }
                                    );
                                }}
                                style={{
                                    flex: 1,
                                    padding: '10px',
                                    borderRadius: '8px',
                                    border: 'none',
                                    cursor: 'pointer',
                                    background: showArchived
                                        ? '#2563eb'
                                        : '#334155',
                                    color: '#fff'
                                }}
                            >
                                Archived
                            </button>

                        </div>

                        {loading ? (

                            <div style={{
                                padding: 20,
                                color: '#a0aabe'
                            }}>
                                Loading conversations...
                            </div>

                        ) : error ? (

                            <div style={{ padding: 20 }}>
                                <span style={{
                                    color: '#ef4444'
                                }}>
                                    {error}
                                </span>
                            </div>

                        ) : visibleConversations.length === 0 ? (

                            <div style={{
                                padding: 20,
                                color: '#a0aabe'
                            }}>
                                {showArchived
                                    ? 'No archived conversations.'
                                    : 'No active conversations.'}
                            </div>

                        ) : (

                            <ul className="conversation-list">

                                {visibleConversations.map(conv => {

                                    const otherParticipant =
                                        conv.participants?.find(
                                            p => String(p._id) !== currentUserId
                                        );

                                    const title = otherParticipant
                                        ? (
                                            otherParticipant.name ||
                                            otherParticipant.username ||
                                            'Chat'
                                        )
                                        : 'Chat';

                                    const initials = title
                                        .substring(0, 2)
                                        .toUpperCase();

                                    return (
                                        <li
                                            key={conv._id}
                                            className={`conversation-item ${
                                                activeConversation?._id === conv._id
                                                    ? 'active'
                                                    : ''
                                            }`}
                                            onClick={() =>
                                                setSearchParams(
                                                    {
                                                        conversation: conv._id
                                                    },
                                                    { replace: true }
                                                )
                                            }
                                        >

                                            <div className="conversation-avatar">
                                                {initials}
                                            </div>

                                            <div className="conversation-details">

                                                <div className="conversation-name">
                                                    {title}
                                                </div>

                                                <RentalDetails
                                                    conversation={conv}
                                                />

                                                <div className="conversation-last-message">
                                                    {conv.lastMessage?.text ||
                                                        'No messages yet'}
                                                </div>

                                            </div>

                                            {conv.unreadCount > 0 && (
                                                <div className="unread-badge">
                                                    {conv.unreadCount}
                                                </div>
                                            )}

                                        </li>
                                    );
                                })}

                            </ul>

                        )}

                    </div>

                    {/* Main Chat Area */}
                    {activeConversation ? (

                        <div className="chat-main">

                            <div className="chat-header">

                                <div className="chat-header-title">

                                    {activeConversation.participants?.find(
                                        p => String(p._id) !== currentUserId
                                    )?.name || 'Conversation'}

                                </div>

                                <RentalDetails
                                    conversation={activeConversation}
                                />

                                {/* Archive and Restore button */}
                                <button
                                    type="button"
                                    onClick={handleArchiveConversation}
                                    disabled={archivePending}
                                    style={{
                                        marginLeft: 'auto',
                                        padding: '8px 14px',
                                        borderRadius: '8px',
                                        border: '1px solid #64748b',
                                        background: '#334155',
                                        color: '#fff',
                                        cursor: archivePending
                                            ? 'wait'
                                            : 'pointer'
                                    }}
                                >
                                    {archivePending
                                        ? 'Saving…'
                                        : activeConversation.archived
                                            ? 'Restore'
                                            : 'Archive'}
                                </button>

                            </div>

                            {/* Messages */}
                            <div className="messages-container">

                                {messages.map((msg, idx) => {

                                    const isSentByMe =
                                        String(msg.sender) === currentUserId;

                                    return (
                                        <div
                                            key={msg._id || idx}
                                            className={`message-wrapper ${
                                                isSentByMe
                                                    ? 'sent'
                                                    : 'received'
                                            }`}
                                        >

                                            <div className="message-bubble">
                                                {msg.text}
                                            </div>

                                            <div className="message-meta">

                                                {formatTime(msg.createdAt)}
                                                {isSentByMe && msg.readAt && (
                                                    <span className="message-read-status">
                                                        ✓✓
                                                    </span>
                                                )}
                                                {isSentByMe && !msg.readAt && (
                                                    <span
                                                        className="message-read-status"
                                                        style={{
                                                            color: '#a0aabe'
                                                        }}
                                                    >
                                                        ✓
                                                    </span>
                                                )}
                                            </div>
                                        </div>
                                    );
                                })}
                                <div ref={messagesEndRef} />
                            </div>
                           {/* Typing indicator */}
                            <div className="typing-indicator">

                                {Object.keys(typingUsers).some(
                                    k => k.startsWith(activeConversation._id)
                                ) && 'Someone is typing...'}

                            </div>
                           {/* Message input */}
                            <div className="chat-input-area">
                                {!canSend && (
                                    <div role="status">

                                        {joinError ||
                                            'Connecting to this conversation…'}

                                        {joinError && (
                                            <button
                                                type="button"
                                                onClick={() =>
                                                    setJoinAttempt(n => n + 1)
                                                }
                                            >
                                                Retry
                                            </button>
                                      )}

                                    </div>
                                )}
                                {sendError && (
                                    <div role="alert">
                                        {sendError}
                                    </div>
                                )}
                                <form
                                    className="chat-input-form"
                                    onSubmit={sendMessage}
                                >

                                    <input
                                        type="text"
                                        className="chat-input"
                                        placeholder="Type a message..."
                                        value={inputText}
                                        onChange={handleTextChange}
                                    />

                                    <button
                                        type="submit"
                                        className="btn-send"
                                        disabled={
                                            !inputText.trim() ||
                                            !canSend ||
                                            sending
                                        }
                                    >
                                        Send
                                    </button>
                                </form>
                            </div>
                        </div>
                    ) : (
                        <div className="chat-empty-state">

                            <svg
                                width="48"
                                height="48"
                                viewBox="0 0 24 24"
                                fill="none"
                                stroke="currentColor"
                                strokeWidth="1.5"
                                style={{ marginBottom: 15 }}
                            >
                                <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
                            </svg>

                            <h3>Your Messages</h3>

                            <p>
                                {requestedId && !loading && !error
                                    ? 'This conversation is unavailable. Select another conversation from the sidebar.'
                                    : 'Select a conversation from the sidebar to start chatting.'}
                            </p>
                        </div>
                    )}
                </div>
            </div>
        </>
    );
}
