'use strict';

const express = require('express');
const path = require('node:path');
const { mkdir, writeFile } = require('node:fs/promises');
const { randomUUID } = require('node:crypto');

const app = express();
const port = process.env.PORT || 5501;
const dataDirectory = process.env.CE1_DATA_DIR || path.join(__dirname, 'data');

app.use(express.json({ limit: '24kb' }));
for (const directory of ['html', 'css', 'js', 'assets']) {
    app.use('/' + directory, express.static(path.join(__dirname, directory)));
}
app.get('/', (req, res) => res.redirect('/html/index.html'));

app.post('/api/contact', async (req, res) => {
    const fields = {};
    for (const [name, limit] of Object.entries({ name: 100, email: 255, subject: 200, message: 2000 })) {
        const value = req.body?.[name];
        if (typeof value !== 'string' || !value.trim() || value.trim().length > limit) {
            return res.status(400).json({ message: 'Please enter a valid ' + name + '.' });
        }
        fields[name] = value.trim();
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(fields.email)) {
        return res.status(400).json({ message: 'Please enter a valid email address.' });
    }

    const id = randomUUID();
    try {
        await mkdir(dataDirectory, { recursive: true, mode: 0o700 });
        await writeFile(path.join(dataDirectory, id + '.json'), JSON.stringify({
            id, ...fields, createdAt: new Date().toISOString()
        }), { flag: 'wx', mode: 0o600 });
        res.status(201).json({ id });
    } catch (error) {
        console.error('Could not save contact message:', error.code);
        res.status(500).json({ message: 'Could not save your message. Please try again.' });
    }
});

app.listen(port, '127.0.0.1', () => console.log('CE1 is running at http://localhost:' + port));
