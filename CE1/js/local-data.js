// Adapt the original browser records to the fields used by the feedback and admin screens.
function localFeedbackRows() {
    return getFeedback().map(row => ({
        _id: row.id, rating: Number(row.rating), comment: row.message,
        createdAt: row.date, user: { name: row.name }
    }));
}

function localUserRows(users) {
    const premium = new Set(getPremiumUsers(users));
    return users.map(user => ({
        _id: user.ce1Id, name: user.username, email: user.useremail,
        role: user.role || 'customer', kycStatus: user.kycStatus || 'none',
        isPro: premium.has(user) || user.isPro === true, createdAt: user.createdAt,
        premiumPurchaseDate: user.premiumPurchaseDate, premiumExpiryDate: user.premiumExpiryDate
    }));
}

function countBy(values) {
    const counts = new Map();
    for (const value of values) {
        if (value != null) counts.set(value, (counts.get(value) || 0) + 1);
    }
    return Array.from(counts, ([_id, count]) => ({ _id, count }));
}

function localOverview(users, feedback) {
    const proUsers = users.filter(user => user.isPro).length;
    const dateCounts = rows => countBy(rows.map(row => row.createdAt?.slice(0, 10)).filter(Boolean).sort());
    return {
        userStats: {
            totalUsers: users.length, proUsers, nonProUsers: users.length - proUsers,
            roleDistribution: countBy(users.map(user => user.role)),
            kycDistribution: countBy(users.map(user => user.kycStatus)),
            registrationTrend: dateCounts(users)
        },
        feedbackStats: {
            totalFeedback: feedback.length,
            averageRating: feedback.length ? feedback.reduce((sum, row) => sum + row.rating, 0) / feedback.length : 0,
            ratingDistribution: countBy(feedback.map(row => row.rating)),
            feedbackTrend: dateCounts(feedback)
        }
    };
}

function localPageRequest(path, method, body) {
    const current = localStorage.getItem('isLoggedIn') === 'true' ? getLoggedInUser() : null;
    if (path === '/feedback' && method === 'GET') return { success: true, feedbacks: localFeedbackRows() };
    if (path === '/feedback' && method === 'POST') {
        if (!current) throw new Error('Please log in to submit feedback.');
        const feedback = getFeedback();
        feedback.unshift({
            id: crypto.randomUUID(), name: current.username, email: current.useremail,
            rating: body.rating, message: body.comment, date: new Date().toISOString(), status: 'Visible'
        });
        saveFeedback(feedback);
        return { success: true };
    }

    if (!current || (current.role !== 'admin' && current.useremail !== 'admin@rentflow.com')) {
        throw new Error('Admin access is required.');
    }
    if (path.startsWith('/feedback/') && method === 'DELETE') {
        const id = path.slice('/feedback/'.length);
        saveFeedback(getFeedback().filter(row => row.id !== id));
        return { success: true };
    }

    const users = getUsers();
    // Older CE1 accounts use editable email addresses as their only identifier.
    if (users.some(user => !user.ce1Id)) {
        for (const user of users) user.ce1Id ||= crypto.randomUUID();
        saveUsers(users);
    }
    if (path === '/admin/users' && method === 'GET') return { success: true, users: localUserRows(users) };
    if (path === '/admin/analytics/overview' && method === 'GET') {
        return { success: true, data: localOverview(localUserRows(users), localFeedbackRows()) };
    }
    const user = users.find(row => path === '/admin/users/' + row.ce1Id);
    if (!user) throw new Error('Record not found.');
    if (method === 'DELETE') {
        saveUsers(users.filter(row => row !== user));
    } else if (method === 'PATCH') {
        if (body.email && users.some(row => row !== user && row.useremail === body.email)) {
            throw new Error('This email is already in use.');
        }
        const editingSelf = user.useremail === current.useremail;
        if (body.name !== undefined) user.username = body.name;
        if (body.email !== undefined) user.useremail = body.email;
        if (body.role !== undefined) user.role = body.role;
        if (body.kycStatus !== undefined) user.kycStatus = body.kycStatus;
        if (body.isPro !== undefined) {
            user.isPro = body.isPro;
            if (!body.isPro) user.isPremium = false;
        }
        saveUsers(users);
        if (editingSelf) localStorage.setItem('current_user', JSON.stringify(user));
    } else {
        throw new Error('Unsupported operation.');
    }
    return { success: true };
}
