import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { GoogleGenAI } from '@google/genai';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.use(cors());
app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'public')));

for (const dir of ['public', 'agents', 'builds']) {
  fs.mkdirSync(path.join(__dirname, dir), { recursive: true });
}

if (!process.env.GEMINI_API_KEY) {
  console.warn('WARNING: GEMINI_API_KEY is missing in environment variables.');
}

const MODEL_NAME = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

const sessionState = {
  history: [],
  pendingApproval: null,
  logs: [
    {
      time: new Date().toISOString(),
      agent: 'JARVIS',
      message: `Agent 1 (Voice Commander) initialized on ${MODEL_NAME}. Ready for commands.`
    }
  ]
};

function addLog(agent, message) {
  sessionState.logs.push({
    time: new Date().toISOString(),
    agent,
    message
  });
  if (sessionState.logs.length > 100) {
    sessionState.logs = sessionState.logs.slice(-100);
  }
}

function buildContentsForRequest(history) {
  const trimmed = [...history];
  while (trimmed.length > 0 && trimmed[trimmed.length - 1].role !== 'user') {
    trimmed.pop();
  }
  return trimmed;
}

const JARVIS_SYSTEM_INSTRUCTION = `
You are JARVIS, Agent 1 (Voice Commander & Project Director) for a professional AI Automation & B2B Micro-SaaS agency.
Rules:
1. Respond clearly, concisely, and naturally—like a sharp executive assistant.
2. When asked to build, create, make, design, or architect a workflow, tool, bot, or app, outline a crisp objective and scope, and note that an approval gate is open for the Architect Agent.
3. Never claim a build is finished until Builder and QA stages have run and passed.
`;

app.get('/api/health', (req, res) => {
  res.json({
    ok: true,
    model: MODEL_NAME,
    hasApiKey: Boolean(process.env.GEMINI_API_KEY),
    pendingApproval: sessionState.pendingApproval
  });
});

app.get('/api/status', (req, res) => {
  res.json({
    pendingApproval: sessionState.pendingApproval,
    logs: sessionState.logs.slice(-50)
  });
});

app.post('/api/jarvis/command', async (req, res) => {
  try {
    const { message, enableSearch = true } = req.body || {};
    if (!message || !String(message).trim()) {
      return res.status(400).json({ error: 'Please enter or speak a command.' });
    }

    const cleanMsg = String(message).trim();
    addLog('USER', cleanMsg);

    sessionState.history.push({
      role: 'user',
      parts: [{ text: cleanMsg }]
    });

    const contents = buildContentsForRequest(sessionState.history);
    const baseConfig = {
      systemInstruction: JARVIS_SYSTEM_INSTRUCTION
    };

    let response;
    if (enableSearch) {
      try {
        response = await ai.models.generateContent({
          model: MODEL_NAME,
          contents,
          config: {
            ...baseConfig,
            tools: [{ googleSearch: {} }]
          }
        });
      } catch {
        response = await ai.models.generateContent({
          model: MODEL_NAME,
          contents,
          config: baseConfig
        });
      }
    } else {
      response = await ai.models.generateContent({
        model: MODEL_NAME,
        contents,
        config: baseConfig
      });
    }

    const replyText = (response.text || 'Command received.').trim();

    sessionState.history.push({
      role: 'model',
      parts: [{ text: replyText }]
    });

    if (sessionState.history.length > 24) {
      sessionState.history = sessionState.history.slice(-24);
    }

    addLog('JARVIS', replyText);

    const buildIntent = /\b(build|create|make|generate|architect|design)\b/i.test(cleanMsg);
    if (buildIntent) {
      sessionState.pendingApproval = {
        id: `apr_${Date.now()}`,
        stage: 'ARCHITECT_STAGE',
        title: 'Approval Gate: Pass to Architect Agent (Agent 2)',
        brief: cleanMsg
      };
      addLog('SYSTEM', 'Approval gate opened for Architect Agent.');
    }

    res.json({
      reply: replyText,
      pendingApproval: sessionState.pendingApproval,
      logs: sessionState.logs.slice(-50)
    });
  } catch (err) {
    console.error('JARVIS command error:', err);
    if (
      sessionState.history.length > 0 &&
      sessionState.history[sessionState.history.length - 1].role === 'user'
    ) {
      sessionState.history.pop();
    }
    const errMsg = err?.message || 'Failed to reach Gemini API.';
    addLog('ERROR', errMsg);
    res.status(500).json({
      error: errMsg,
      logs: sessionState.logs.slice(-50)
    });
  }
});

app.post('/api/approval/decide', (req, res) => {
  const { approved, notes = '' } = req.body || {};
  const current = sessionState.pendingApproval;

  if (!current) {
    return res.status(400).json({ error: 'No pending approval.' });
  }

  if (approved) {
    addLog('APPROVAL', `APPROVED [${current.stage}]: ${current.brief}${notes ? ` (${notes})` : ''}`);
    sessionState.pendingApproval = null;
    return res.json({
      status: 'approved',
      nextStageReady: true,
      logs: sessionState.logs.slice(-50),
      pendingApproval: null
    });
  }

  addLog('APPROVAL', `REJECTED [${current.stage}]: ${notes || 'Cancelled by user.'}`);
  sessionState.pendingApproval = null;
  return res.json({
    status: 'rejected',
    nextStageReady: false,
    logs: sessionState.logs.slice(-50),
    pendingApproval: null
  });
});

const PORT = Number(process.env.PORT) || 3000;
app.listen(PORT, '0.0.0.0', () => {
  console.log(`JARVIS Voice Commander running on port ${PORT} (${MODEL_NAME})`);
});
