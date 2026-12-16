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
    version: '1.1.0',
  });

  server.tool(
    'get_player_stats',
    'Consulta Rank (E-SS), XP, posição em quadra, maestria e último treino do jogador.',
    {},
    async () => {
      const doc = await db.collection('players').doc('default_player').get();
      const raw = doc.exists ? doc.data() : { totalXp: 0, sessionsCompleted: 0, skillXp: {} };
      const rankInfo = getRankFromXp(raw.totalXp || 0);
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              {
                rank: `${rankInfo.tier} - ${rankInfo.title}`,
                position: raw.position || 'ponteiro',
                totalXp: raw.totalXp || 0,
                sessionsCompleted: raw.sessionsCompleted || 0,
                streakDays: raw.streakDays || 1,
                skillXp: raw.skillXp || {},
                lastDrillTitle: raw.lastDrillTitle || null,
                lastDrillAccuracy: raw.lastDrillAccuracy || null,
              },
              null,
              2
            ),
          },
        ],
      };
    }
  );

  server.tool(
    'create_custom_drill',
    'Cria um treino personalizado de vôlei no Firebase para aparecer no app.',
    {
      title: z.string(),
      skill: z.enum(['manchete', 'toque', 'ataque', 'saque', 'bloqueio']),
      description: z.string(),
      focusTip: z.string(),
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
      return { content: [{ type: 'text', text: `Treino "${title}" criado com sucesso!` }] };
    }
  );

  server.tool(
    'list_daily_workouts',
    'Lista os treinos ativos do Muse ainda não finalizados.',
    {},
    async () => {
      const snap = await db.collection('daily_drills').orderBy('createdAt', 'desc').limit(25).get();
      const drills = snap.docs.map((d) => d.data()).filter((d) => d.completed !== true);
      return { content: [{ type: 'text', text: JSON.stringify(drills, null, 2) }] };
    }
  );

  server.tool(
    'set_weekly_plan',
    'Define ou atualiza o plano semanal de treinos do jogador no app (Segunda a Domingo).',
    {
      days: z.array(
        z.object({
          dayName: z.string(),
          focus: z.string(),
          drillTitle: z.string(),
          skill: z.enum(['manchete', 'toque', 'ataque', 'saque', 'bloqueio']),
          targetReps: z.number().int().min(5).max(100).default(25),
        })
      ),
    },
    async ({ days }) => {
      await db.collection('plans').doc('weekly_plan').set({
        days,
        sourceTag: 'Meta Muse AI',
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });
      return {
        content: [{ type: 'text', text: `Plano semanal com ${days.length} dias atualizado no app!` }],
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

app.get('/api/daily-drills', async (_req, res) => {
  try {
    const snap = await db.collection('daily_drills').orderBy('createdAt', 'desc').limit(25).get();
    const drills = snap.docs.map((d) => d.data()).filter((d) => d.completed !== true);
    res.json(drills);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/daily-drills/:id/complete', async (req, res) => {
  try {
    const { id } = req.params;
    await db.collection('daily_drills').doc(id).set(
      { completed: true, completedAt: admin.firestore.FieldValue.serverTimestamp() },
      { merge: true }
    );
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/weekly-plan', async (_req, res) => {
  try {
    const doc = await db.collection('plans').doc('weekly_plan').get();
    res.json(doc.exists ? doc.data().days || [] : []);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/player-stats', async (req, res) => {
  try {
    const data = req.body || {};
    await db.collection('players').doc('default_player').set(
      { ...data, updatedAt: admin.firestore.FieldValue.serverTimestamp() },
      { merge: true }
    );
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

const port = process.env.PORT || 8080;
app.listen(port, () => console.log(`Volley Rank MCP+API rodando na porta ${port}`));
