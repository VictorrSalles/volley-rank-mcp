import express from 'express';
import admin from 'firebase-admin';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';

// No Google Cloud Run, o firebase-admin autentica automaticamente no seu projeto!
admin.initializeApp();
const db = admin.firestore();

const app = express();
app.use(express.json());

function createMcpServer() {
  const server = new McpServer({
    name: 'volley-rank-ai-mcp',
    version: '1.0.0',
  });

  // Ferramenta 1: Muse lê o Rank e XP do jogador no Firebase
  server.tool(
    'get_player_stats',
    'Consulta o Rank atual (E-SS), XP total e maestria por fundamento no Firebase.',
    {},
    async () => {
      const doc = await db.collection('players').doc('default_player').get();
      const data = doc.exists ? doc.data() : { totalXp: 0, sessionsCompleted: 0 };
      return {
        content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
      };
    }
  );

  // Ferramenta 2: Muse cria um treino personalizado direto no App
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
        isCustom: true,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
      };
      await db.collection('daily_drills').doc(drill.id).set(drill);
      return {
        content: [{ type: 'text', text: `Treino "${title}" criado com sucesso para o app!` }],
      };
    }
  );

  // Ferramenta 3: Muse lista os treinos ativos
  server.tool(
    'list_daily_workouts',
    'Lista todos os treinos diários e criados pelo Muse no Firebase.',
    {},
    async () => {
      const snap = await db.collection('daily_drills').orderBy('createdAt', 'desc').limit(10).get();
      const drills = snap.docs.map((d) => d.data());
      return {
        content: [{ type: 'text', text: JSON.stringify(drills, null, 2) }],
      };
    }
  );

  return server;
}

// Endpoint MCP (Streamable HTTP) para o Meta Muse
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

// Endpoint API REST para o App Flutter (WorkoutSyncService)
app.get('/api/daily-drills', async (_req, res) => {
  try {
    const snap = await db.collection('daily_drills').orderBy('createdAt', 'desc').limit(15).get();
    const drills = snap.docs.map((d) => d.data());
    res.json(drills);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

const port = process.env.PORT || 8080;
app.listen(port, () => console.log(`Volley Rank MCP+API rodando na porta ${port}`));
