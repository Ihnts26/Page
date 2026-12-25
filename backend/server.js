const express = require('express');
const nodemailer = require('nodemailer');
const cors = require('cors');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
require('dotenv').config();

const app = express();
app.use(express.json());
app.use(cors());

const CHAT_DATA_FILE = process.env.CHAT_DATA_FILE ||
  path.join(__dirname, 'chat-data.json');
const CHAT_ADMIN_TOKEN = process.env.CHAT_ADMIN_TOKEN || '';

function readChatData() {
  try {
    return JSON.parse(fs.readFileSync(CHAT_DATA_FILE, 'utf8'));
  } catch (error) {
    return { conversations: [] };
  }
}

function writeChatData(data) {
  fs.writeFileSync(CHAT_DATA_FILE, JSON.stringify(data, null, 2));
}

function saveChatMessage(sessionId, name, email, text, sender) {
  const data = readChatData();
  let conversation = data.conversations.find(
    (item) => item.sessionId === sessionId
  );

  if (!conversation) {
    conversation = {
      sessionId,
      name: name || 'Visitor',
      email: email || '',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      messages: []
    };
    data.conversations.unshift(conversation);
  }

  conversation.updatedAt = new Date().toISOString();
  conversation.messages.push({
    id: crypto.randomUUID(),
    text,
    sender,
    createdAt: new Date().toISOString()
  });

  writeChatData(data);
  broadcastChat(sessionId, conversation);
  return conversation;
}

const chatStreams = new Map();

function broadcastChat(sessionId, conversation) {
  for (const stream of chatStreams.values()) {
    if (stream.sessionId === sessionId || stream.sessionId === '*') {
      stream.response.write(
        `data: ${JSON.stringify(conversation)}\n\n`
      );
    }
  }
}

function requireChatAdmin(req, res, next) {
  if (!CHAT_ADMIN_TOKEN) {
    return res.status(503).json({
      error: 'CHAT_ADMIN_TOKEN is not configured'
    });
  }

  const token = req.get('x-chat-admin-token');
  const tokenHash = crypto.createHash('sha256').update(token || '').digest();
  const configuredHash = crypto.createHash('sha256')
    .update(CHAT_ADMIN_TOKEN)
    .digest();

  if (!crypto.timingSafeEqual(tokenHash, configuredHash)) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  next();
}

// Email configuration
const transporter = nodemailer.createTransport({
  service: 'gmail',
  auth: {
    user: process.env.EMAIL_USER,
    pass: process.env.EMAIL_PASSWORD,
  },
});

// Health check endpoint
app.get('/', (req, res) => {
  res.json({ message: 'Contact form backend is running!' });
});

// Contact form endpoint
app.post('/api/contact', async (req, res) => {
  try {
    const { name, email, message } = req.body;

    // Validate input
    if (!name || !email || !message) {
      return res.status(400).json({ error: 'All fields required' });
    }

    // Basic email validation
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(email)) {
      return res.status(400).json({ error: 'Invalid email format' });
    }

    // Send email
    await transporter.sendMail({
      from: process.env.EMAIL_USER,
      to: process.env.CONTACT_EMAIL,
      subject: `New Contact from ${name}`,
      html: `<p><strong>Name:</strong> ${name}</p>
             <p><strong>Email:</strong> ${email}</p>
             <p><strong>Message:</strong> ${message}</p>`,
    });

    res.json({ success: true, message: 'Email sent successfully!' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to send email' });
  }
});

app.post('/api/chat/messages', (req, res) => {
  const name = String(req.body.name || '').trim().slice(0, 200);
  const email = String(req.body.email || '').trim().slice(0, 320);
  const text = String(req.body.message || '').trim().slice(0, 10000);
  let sessionId = String(req.body.sessionId || '').trim();

  if (!name || !email || !text) {
    return res.status(400).json({
      error: 'Name, email and message are required'
    });
  }

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ error: 'Invalid email format' });
  }

  if (!sessionId) {
    sessionId = crypto.randomUUID();
  }

  const conversation = saveChatMessage(
    sessionId,
    name,
    email,
    text,
    'visitor'
  );

  res.json({ success: true, sessionId, conversation });
});

app.get('/api/chat/messages', (req, res) => {
  const sessionId = String(req.query.sessionId || '').trim();
  if (!sessionId) {
    return res.status(400).json({ error: 'sessionId is required' });
  }

  const conversation = readChatData().conversations.find(
    (item) => item.sessionId === sessionId
  );
  res.json(conversation || { sessionId, messages: [] });
});

app.get('/api/chat/stream', (req, res) => {
  const sessionId = String(req.query.sessionId || '').trim();
  if (!sessionId) {
    return res.status(400).json({ error: 'sessionId is required' });
  }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  const streamId = crypto.randomUUID();
  chatStreams.set(streamId, { sessionId, response: res });

  req.on('close', () => chatStreams.delete(streamId));
  res.write(': connected\n\n');
});

app.get('/api/chat/conversations', requireChatAdmin, (req, res) => {
  res.json(readChatData().conversations);
});

app.post('/api/chat/reply', requireChatAdmin, (req, res) => {
  const sessionId = String(req.body.sessionId || '').trim();
  const text = String(req.body.message || '').trim().slice(0, 10000);

  if (!sessionId || !text) {
    return res.status(400).json({
      error: 'sessionId and message are required'
    });
  }

  const conversation = readChatData().conversations.find(
    (item) => item.sessionId === sessionId
  );
  if (!conversation) {
    return res.status(404).json({ error: 'Conversation not found' });
  }

  const updated = saveChatMessage(
    sessionId,
    conversation.name,
    conversation.email,
    text,
    'owner'
  );
  res.json({ success: true, conversation: updated });
});

app.get('/chat-admin', (req, res) => {
  res.type('html').send(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>KEA Chat Admin</title>
  <style>
    *{box-sizing:border-box}body{margin:0;font-family:Arial,sans-serif;background:#f1f5f9;color:#0f172a}
    main{max-width:900px;margin:auto;padding:24px}.grid{display:grid;grid-template-columns:260px 1fr;gap:16px}
    .panel{background:white;border:1px solid #cbd5e1;border-radius:12px;overflow:hidden}
    .list{max-height:70vh;overflow:auto}.conversation{padding:12px;border-bottom:1px solid #e2e8f0;cursor:pointer}
    .conversation.active{background:#e7effa}.messages{height:55vh;overflow:auto;padding:16px;display:flex;flex-direction:column;gap:8px}
    .message{max-width:80%;padding:9px 11px;border-radius:12px}.visitor{align-self:flex-start;background:#e7effa}.owner{align-self:flex-end;background:#2563eb;color:white}
    form{display:flex;gap:8px;padding:12px;border-top:1px solid #e2e8f0}input{flex:1;padding:10px;border:1px solid #cbd5e1;border-radius:7px}button{padding:10px 14px;border:0;border-radius:7px;background:#2563eb;color:white;font-weight:bold}
    @media(max-width:650px){.grid{grid-template-columns:1fr}.list{max-height:180px}}
  </style>
</head>
<body><main><h1>KEA Chat</h1><div class="grid">
  <div class="panel list" id="list"></div>
  <div class="panel"><div class="messages" id="messages"></div>
    <form id="reply-form"><input id="reply" placeholder="Reply to visitor..." required><button>Send</button></form>
  </div>
</div></main><script>
const token=prompt('Enter chat admin token');
let selected=null;
async function api(path,options={}){options.headers={...(options.headers||{}),'x-chat-admin-token':token,'content-type':'application/json'};const r=await fetch(path,options);if(!r.ok)throw new Error(await r.text());return r.json()}
async function load(){const data=await api('/api/chat/conversations');const list=document.querySelector('#list');list.innerHTML='';data.forEach(c=>{const el=document.createElement('div');el.className='conversation'+(selected===c.sessionId?' active':'');el.innerHTML='<strong>'+escapeHtml(c.name)+'</strong><br><small>'+escapeHtml(c.email)+'</small>';el.onclick=()=>{selected=c.sessionId;render(c)};list.appendChild(el)})}
function escapeHtml(v){const d=document.createElement('div');d.textContent=v||'';return d.innerHTML}
function render(c){const m=document.querySelector('#messages');m.innerHTML='';c.messages.forEach(x=>{const el=document.createElement('div');el.className='message '+x.sender;el.textContent=x.text;m.appendChild(el)});m.scrollTop=m.scrollHeight}
document.querySelector('#reply-form').onsubmit=async e=>{e.preventDefault();const input=document.querySelector('#reply');if(!selected||!input.value.trim())return;await api('/api/chat/reply',{method:'POST',body:JSON.stringify({sessionId:selected,message:input.value.trim()})});input.value='';await load()};
load();setInterval(load,3000);
</script></body></html>`);
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Server running on port ${PORT}`));
