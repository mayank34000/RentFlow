import { useRef, useState } from 'react';

const emptyMessages = [];

function mergeMessages(current, incoming) {
    const byId = new Map(current.map(message => [message._id, message]));
    let changed = false;
    for (const message of incoming) {
        const existing = byId.get(message._id);
        if (!existing || (message.readAt && !existing.readAt)) {
            byId.set(message._id, message);
            changed = true;
        }
    }
    if (!changed) return current;
    return Array.from(byId.values()).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export function useChatMessages(activeId) {
    const [history, setHistory] = useState({});
    const messages = history[activeId] || emptyMessages;

    function addMessages(conversationId, incoming) {
        setHistory(prev => {
            const current = prev[conversationId] || emptyMessages;
            const updated = mergeMessages(current, incoming);
            return current === updated ? prev : { ...prev, [conversationId]: updated };
        });
    }
    return { messages, addMessages, setHistory };
}

export function useMessageDraft(activeId) {
    const [drafts, setDrafts] = useState({});
    const [status, setStatus] = useState({});
    const attempts = useRef({});
    const draft = drafts[activeId] || '';

    function setDraft(value) {
        setDrafts(prev => ({ ...prev, [activeId]: value }));
    }

    async function sendDraft(deliver, onSaved) {
        const text = draft.trim();
        const previous = attempts.current[activeId];
        if (!activeId || !text || previous?.pending) return;
        // Reuse the ID if a send was saved but its acknowledgement was lost.
        const messageId = previous?.text === text ? previous.messageId :
            Array.from(crypto.getRandomValues(new Uint8Array(12)), byte => byte.toString(16).padStart(2, '0')).join('');
        attempts.current[activeId] = { text, messageId, pending: true };
        setStatus(prev => ({ ...prev, [activeId]: { sending: true } }));
        try {
            const reply = await deliver({ text, messageId });
            if (!reply?.success || !reply.message?._id || reply.message.conversation !== activeId) {
                throw new Error(typeof reply?.message === 'string' ? reply.message : 'Delivery could not be confirmed.');
            }
            onSaved(reply.message);
            delete attempts.current[activeId];
            setDrafts(prev => prev[activeId] === draft ? { ...prev, [activeId]: '' } : prev);
            setStatus(prev => ({ ...prev, [activeId]: {} }));
        } catch (err) {
            attempts.current[activeId].pending = false;
            setStatus(prev => ({ ...prev, [activeId]: { error: err.message || 'Could not send message.' } }));
        }
    }

    return { draft, setDraft, sendDraft, sending: status[activeId]?.sending, sendError: status[activeId]?.error };
}
