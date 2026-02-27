#!/usr/bin/env node
/**
 * ContentFlow Web App
 * Self-serve content repurposing tool — the $29/mo product.
 * 
 * Supports: OpenAI and Anthropic APIs (user provides their own key, or we use ours)
 * 
 * Usage: OPENAI_API_KEY=sk-... node server.js
 * Port: 3000 (or PORT env)
 */

const express = require('express');
const https = require('https');
const path = require('path');
const crypto = require('crypto');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// --- Simple File-Based Storage ---
const DATA_DIR = path.join(__dirname, 'data');
try { require('fs').mkdirSync(DATA_DIR, { recursive: true }); } catch {}
const fs = require('fs');

function readJSON(file, fallback = []) {
  try { return JSON.parse(fs.readFileSync(path.join(DATA_DIR, file), 'utf8')); } catch { return fallback; }
}
function writeJSON(file, data) {
  fs.writeFileSync(path.join(DATA_DIR, file), JSON.stringify(data, null, 2));
}

// --- Rate Limiting (IP-based, in-memory) ---
const usageMap = new Map(); // ip -> { count, resetDate }
const FREE_LIMIT = 3; // per month

function getUsage(ip) {
  const now = new Date();
  const resetKey = `${now.getFullYear()}-${now.getMonth()}`;
  let u = usageMap.get(ip);
  if (!u || u.resetKey !== resetKey) {
    u = { count: 0, resetKey };
    usageMap.set(ip, u);
  }
  return u;
}

function checkAndIncrement(ip) {
  const u = getUsage(ip);
  if (u.count >= FREE_LIMIT) return false;
  u.count++;
  return true;
}

// --- Platform Prompts ---
const PLATFORMS = {
  twitter: {
    name: 'Twitter/X Threads',
    prompt: (text, tone) => `You are an expert social media content creator. Convert the following content into 3 compelling Twitter/X threads (each 4-8 tweets).

Tone: ${tone}
Rules:
- First tweet must be a strong hook
- Each tweet under 280 characters
- Use line breaks for readability
- End each thread with a call-to-action
- Include relevant emojis sparingly
- No hashtags in the thread body

Content to repurpose:
${text}

Output format: Number each thread and each tweet within. Use markdown formatting.`
  },
  linkedin: {
    name: 'LinkedIn Posts',
    prompt: (text, tone) => `You are an expert LinkedIn content creator. Convert the following content into 3 LinkedIn posts.

Tone: ${tone} but professional
Rules:
- Strong opening line (hook)
- Short paragraphs (1-2 sentences each)
- Personal story angle when possible
- End with a question to drive engagement
- 800-1500 characters each

Content to repurpose:
${text}

Output format: Number each post. Separate with ---. Use markdown formatting.`
  },
  newsletter: {
    name: 'Newsletter Draft',
    prompt: (text, tone) => `You are an expert newsletter writer. Convert the following content into a newsletter issue.

Tone: ${tone}, conversational
Rules:
- Compelling subject line (and 2 alternatives)
- Opening hook (2-3 sentences)
- Main body: 3-4 key insights with headers
- Closing: one actionable takeaway
- 800-1200 words total

Content to repurpose:
${text}

Output the full newsletter draft with markdown formatting.`
  },
  quotes: {
    name: 'Key Quotes & Hooks',
    prompt: (text, tone) => `Extract the most powerful, shareable quotes and ideas from this content.

Rules:
- Pull 8-12 standalone quotes/insights
- Each should be punchy and memorable
- Add a 1-line "why this matters" under each
- Also generate 5 hook variations

Content:
${text}

Output format: Number each quote, then list hooks separately. Use markdown.`
  }
};

const TONES = {
  explorer: 'Curious, philosophical, blending Eastern wisdom with modern insight. Think Alan Watts meets modern tech founder.',
  professional: 'Clear, authoritative, data-informed. Think HBR meets personal blog.',
  casual: 'Friendly, conversational, relatable. Like texting a smart friend.',
  provocative: 'Bold, contrarian, challenges conventional thinking.'
};

// --- LLM Calls ---
function callOpenAI(apiKey, prompt) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify({
      model: 'gpt-4o-mini',
      messages: [{ role: 'user', content: prompt }],
      max_tokens: 4096
    });
    const req = https.request({
      hostname: 'api.openai.com',
      path: '/v1/chat/completions',
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${apiKey}` }
    }, res => {
      let body = '';
      res.on('data', d => body += d);
      res.on('end', () => {
        try {
          const json = JSON.parse(body);
          if (json.choices?.[0]) resolve(json.choices[0].message.content);
          else reject(new Error(json.error?.message || 'API error'));
        } catch (e) { reject(e); }
      });
    });
    req.on('error', reject);
    req.write(data);
    req.end();
  });
}

function callAnthropic(apiKey, prompt) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify({
      model: 'claude-sonnet-4-20250514',
      max_tokens: 4096,
      messages: [{ role: 'user', content: prompt }]
    });
    const req = https.request({
      hostname: 'api.anthropic.com',
      path: '/v1/messages',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01'
      }
    }, res => {
      let body = '';
      res.on('data', d => body += d);
      res.on('end', () => {
        try {
          const json = JSON.parse(body);
          if (json.content?.[0]) resolve(json.content[0].text);
          else reject(new Error(json.error?.message || 'API error'));
        } catch (e) { reject(e); }
      });
    });
    req.on('error', reject);
    req.write(data);
    req.end();
  });
}

// --- API Routes ---

// Health check
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', hasDefaultKey: !!(process.env.OPENAI_API_KEY || process.env.ANTHROPIC_API_KEY) });
});

// Waitlist
app.post('/api/waitlist', (req, res) => {
  const { email } = req.body;
  if (!email || !email.includes('@')) return res.status(400).json({ error: 'Valid email required' });
  
  const list = readJSON('waitlist.json');
  if (list.find(e => e.email === email.toLowerCase())) {
    return res.json({ ok: true, message: 'Already on the list!' });
  }
  list.push({ email: email.toLowerCase(), date: new Date().toISOString(), ip: req.ip });
  writeJSON('waitlist.json', list);
  res.json({ ok: true });
});

// Usage check
app.get('/api/usage', (req, res) => {
  const u = getUsage(req.ip);
  res.json({ used: u.count, limit: FREE_LIMIT, remaining: FREE_LIMIT - u.count });
});

// Landing page route
app.get('/launch', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'landing.html'));
});

// Generate content
app.post('/api/generate', async (req, res) => {
  const { text, platforms = ['twitter', 'quotes'], tone = 'explorer', apiKey, provider } = req.body;

  if (!text || text.trim().length < 50) {
    return res.status(400).json({ error: 'Text must be at least 50 characters' });
  }

  // Rate limit (skip if user provides own API key)
  if (!apiKey && !checkAndIncrement(req.ip)) {
    return res.status(429).json({ error: `Free tier limit reached (${FREE_LIMIT}/month). Upgrade to Creator for unlimited access.`, upgrade: true });
  }

  // Determine API key and provider
  const useKey = apiKey || process.env.OPENAI_API_KEY || process.env.ANTHROPIC_API_KEY;
  const useProvider = provider || (apiKey ? (apiKey.startsWith('sk-ant') ? 'anthropic' : 'openai') : 
    (process.env.ANTHROPIC_API_KEY ? 'anthropic' : 'openai'));

  if (!useKey) {
    return res.status(400).json({ error: 'No API key available. Provide your own or contact support.' });
  }

  const truncated = text.slice(0, 15000);
  const toneDesc = TONES[tone] || TONES.explorer;
  const results = {};
  const callLLM = useProvider === 'anthropic' ? callAnthropic : callOpenAI;

  try {
    // Process platforms in parallel
    const promises = platforms.filter(p => PLATFORMS[p]).map(async platform => {
      const prompt = PLATFORMS[platform].prompt(truncated, toneDesc);
      const result = await callLLM(useKey, prompt);
      results[platform] = { name: PLATFORMS[platform].name, content: result };
    });

    await Promise.all(promises);

    res.json({
      id: crypto.randomUUID(),
      generated: new Date().toISOString(),
      tone,
      platforms: results,
      inputLength: truncated.length
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Content Calendar Generator
app.post('/api/calendar', async (req, res) => {
  const { text, weeks = 4, apiKey, provider } = req.body;

  if (!text || text.trim().length < 100) {
    return res.status(400).json({ error: 'Text must be at least 100 characters for calendar generation' });
  }

  if (!apiKey && !checkAndIncrement(req.ip)) {
    return res.status(429).json({ error: `Free tier limit reached (${FREE_LIMIT}/month).`, upgrade: true });
  }

  const useKey = apiKey || process.env.OPENAI_API_KEY || process.env.ANTHROPIC_API_KEY;
  const useProvider = provider || (apiKey ? (apiKey.startsWith('sk-ant') ? 'anthropic' : 'openai') : 
    (process.env.ANTHROPIC_API_KEY ? 'anthropic' : 'openai'));

  if (!useKey) return res.status(400).json({ error: 'No API key available.' });

  const truncated = text.slice(0, 15000);
  const callLLM = useProvider === 'anthropic' ? callAnthropic : callOpenAI;

  const prompt = `You are a content strategist. Given this source content, create a ${weeks}-week content calendar.

For each day that has a post (aim for 5 posts/week across platforms), provide:
- Day number and day of week
- Platform (Twitter, LinkedIn, Newsletter, Instagram caption)
- Post type (thread, single post, story, newsletter)
- The actual ready-to-post content
- Best posting time

Mix formats: threads, single posts, quote graphics, engagement questions, personal stories derived from the source material.

Week 1 should focus on the main ideas. Week 2 on deeper insights. Week 3 on audience engagement. Week 4 on repurposed angles.

Source content:
${truncated}

Output as a structured calendar in markdown. Each entry should be COMPLETE and ready to copy-paste.`;

  try {
    const result = await callLLM(useKey, prompt);
    res.json({
      id: crypto.randomUUID(),
      generated: new Date().toISOString(),
      weeks,
      calendar: result,
      inputLength: truncated.length
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// YouTube transcript fetch
app.post('/api/fetch-transcript', async (req, res) => {
  const { url } = req.body;
  if (!url) return res.status(400).json({ error: 'URL required' });

  const videoIdMatch = url.match(/(?:v=|youtu\.be\/|\/embed\/|\/v\/)([a-zA-Z0-9_-]{11})/);
  if (!videoIdMatch) return res.status(400).json({ error: 'Invalid YouTube URL' });

  const videoId = videoIdMatch[1];

  try {
    // Fetch YouTube page to get captions
    const pageHtml = await new Promise((resolve, reject) => {
      https.get(`https://www.youtube.com/watch?v=${videoId}`, {
        headers: { 'User-Agent': 'Mozilla/5.0', 'Accept-Language': 'en' }
      }, response => {
        let data = '';
        response.on('data', chunk => data += chunk);
        response.on('end', () => resolve(data));
        response.on('error', reject);
      }).on('error', reject);
    });

    const captionMatch = pageHtml.match(/"captionTracks":\s*(\[.*?\])/);
    if (!captionMatch) return res.status(404).json({ error: 'No captions found for this video' });

    const tracks = JSON.parse(captionMatch[1]);
    const track = tracks.find(t => t.languageCode === 'en') || tracks[0];
    if (!track?.baseUrl) return res.status(404).json({ error: 'No caption URL found' });

    // Fetch captions XML
    const captionXml = await new Promise((resolve, reject) => {
      https.get(track.baseUrl, response => {
        let data = '';
        response.on('data', chunk => data += chunk);
        response.on('end', () => resolve(data));
        response.on('error', reject);
      }).on('error', reject);
    });

    // Parse XML to text
    const lines = [];
    const regex = /<text[^>]*>(.*?)<\/text>/gs;
    let match;
    while ((match = regex.exec(captionXml)) !== null) {
      const text = match[1]
        .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\n/g, ' ').trim();
      if (text) lines.push(text);
    }

    res.json({ videoId, transcript: lines.join(' '), lines: lines.length });
  } catch (err) {
    res.status(500).json({ error: `Failed to fetch transcript: ${err.message}` });
  }
});

app.listen(PORT, () => {
  console.log(`\n🚀 ContentFlow running at http://localhost:${PORT}`);
  console.log(`   API key: ${process.env.OPENAI_API_KEY || process.env.ANTHROPIC_API_KEY ? '✅ configured' : '❌ not set (users must provide their own)'}\n`);
});
