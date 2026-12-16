import express from 'express';
import admin from 'firebase-admin';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';

const serviceAccount = process.env.FIREBASE_SERVICE_ACCOUNT
  ? JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)
  : null;

if (serviceAccount) {
  admin.initializeApp({
    credential: admin.credential.cert(serviceAccount),
    projectId: serviceAccount.project_id,
  });
} else {
  admin.initializeApp();
}

const db = admin.firestore();
const app = express();
app.use(express.json());

function getRankFromXp(xp = 0) {
  const tiers = [
    { tier: 'E', title: 'Novato da Quadra', minXp: 0 },
    { tier: 'D', title: 'Aprendiz de Base', minXp: 500 },
    { tier: 'C', title: 'Jogador Amador', minXp: 1500 },
    { tier: 'B', title: 'Competitivo', minXp: 3500 },
    { tier: 'A', title: 'Especialista', minXp: 7000 },
    { tier: 'S', title: 'Elite Nacional', minXp: 13000 },
    { tier: 'SS', title: 'Lenda Olímpica', minXp: 22000 },
  ];
  let current = tiers[0];
  for (const t of tiers) {
    if (xp >= t.minXp) current = t;
  }
  return current;
}

function createMcpServer() {
  const server = new McpServer({
    name: 'volley-rank-ai-mcp',
    version: '1.0.0',
  });

  server.tool(
    'get_player_stats',
    'Consulta o Rank atual (E-SS), XP total, maestria por fundamento e último treino finalizado no app.',
    {},
    async () => {
      const doc = await db.collection('players').doc('default_player').get();
      const raw = doc.exists ? doc.data() : { totalXp: 0, sessionsCompleted: 0, skillXp: {} };
      const rankInfo = getRankFromXp(raw.totalXp || 0);
      const response = {
        rank: `${rankInfo.tier} - ${rankInfo.title}`,
        totalXp: raw.totalXp || 0,
        sessionsCompleted: raw.sessionsCompleted || 0,
        streakDays: raw.streakDays || 1,
        skillXp: raw.skillXp || {},
        lastDrillTitle: raw.lastDrillTitle || null,
        lastDrillAccuracy: raw.lastDrillAccuracy || null,
      };
      return {
        content: [{ type: 'text', text: JSON.stringify(response, null, 2) }],
      };
    }
  );

  server.tool(
    'create_custom_drill',
    'Cria um novo treino personalizado de vôlei no Firebase para aparecer no app.',
    {
      title: z.string().describe('Nome do exercício'),
      skill: z.enum(['manchete', 'toque', 'ataque', 'saque', 'bloqueio']),
      description: z.string().describe('Instrução técnica de execução'),
      focusTip: z.string().describe('Dica principal de postura'),
      targetReps: z.number().int().min(5).max(100).default(25),
      xpReward: z.number().int().min(50).max(1000).default(200),
    },
    async ({ title, skill, description, focusTip, targetReps, xpReward }) => {
      const drill = {
        id: Date.now().toString(),
        title,
        skill,
        description,
        focusTip,
        targetReps,
        xpReward,
        difficulty: 'intermediario',
        sourceTag: 'Meta Muse AI',
        isCustom: false,
        completed: false,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
      };
      await db.collection('daily_drills').doc(drill.id).set(drill);
      return {
        content: [{ type: 'text', text: `Treino "${title}" criado com sucesso para o app!` }],
      };
    }
  );

  server.tool(
    'list_daily_workouts',
    'Lista os treinos ativos criados pelo Muse que ainda não foram finalizados no app.',
    {},
    async () => {
      const snap = await db.collection('daily_drills').orderBy('createdAt', 'desc').limit(25).get();
      const drills = snap.docs
        .map((d) => d.data())
        .filter((d) => d.completed !== true);
      return {
        content: [{ type: 'text', text: JSON.stringify(drills, null, 2) }],
      };
    }
  );

  return server;
}

app.post('/mcp', async (req, res) => {
  try {
    const server = createMcpServer();
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on('close', () => {
      transport.close();
      server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (err) {
    if (!res.headersSent) res.status(500).json({ error: err.message });
  }
});

// Lista apenas treinos pendentes do Muse para o App
app.get('/api/daily-drills', async (_req, res) => {
  try {
    const snap = await db.collection('daily_drills').orderBy('createdAt', 'desc').limit(25).get();
    const drills = snap.docs
      .map((d) => d.data())
      .filter((d) => d.completed !== true);
    res.json(drills);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Marca treino do Muse como concluído quando o jogador finaliza no App
app.post('/api/daily-drills/:id/complete', async (req, res) => {
  try {
    const { id } = req.params;
    await db.collection('daily_drills').doc(id).set(
      {
        completed: true,
        completedAt: admin.firestore.FieldValue.serverTimestamp(),
      },
      { merge: true }
    );
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});
// Recebe o progresso/XP direto do App Flutter e grava no Firebase
app.post('/api/player-stats', async (req, res) => {
  try {
    const data = req.body || {};
    await db.collection('players').doc('default_player').set(
      {
        ...data,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      },
      { merge: true }
    );
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});
const port = process.env.PORT || 8080;
app.listen(port, () => console.log(`Volley Rank MCP+API rodando na porta ${port}`));
