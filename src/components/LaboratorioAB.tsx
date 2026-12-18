import React, { useEffect, useState } from 'react';
import { FlaskConical, Loader2, Trophy } from 'lucide-react';
import { apiRequest } from '../lib/api';

interface Resultado { status: string; vencedor?: 'A' | 'B'; medidos: { A: number; B: number }; texto: string }
interface Projeto {
  id: string;
  atual: { id: string; nome: string; iniciadoEm: string; reservados: { A: number; B: number }; A?: string; B?: string } | null;
  andamento: Resultado | null;
  historico: Array<{ nome: string; concluidoEm: string; resultado: Resultado }>;
  regras: Array<{ texto: string; instrucao: string; desde: string }>;
}

const STATUS: Record<string, string> = { vencedor: '🏆 Vencedor', empate: '⚖️ Empate', sem_interacao: '∅ Sem interação', inconclusivo: '⏳ Inconclusivo' };
const dataBR = (iso?: string) => {
  const d = iso ? new Date(iso) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' }) : '—';
};

export const LaboratorioAB: React.FC<{ projectNames?: Record<string, string> }> = ({ projectNames = {} as Record<string, string> }) => {
  const [projetos, setProjetos] = useState<Projeto[] | null>(null);
  const [erro, setErro] = useState('');

  useEffect(() => {
    apiRequest<{ projetos: Projeto[] }>('/api/admin/laboratorio')
      .then((r) => setProjetos(r.projetos || []))
      .catch((e: any) => { setErro(e?.message || 'Não foi possível carregar o laboratório.'); setProjetos([]); });
  }, []);

  return <section className="froc-panel" data-testid="laboratorio-ab">
    <h3 className="froc-section-title flex items-center gap-2"><FlaskConical size={16} className="text-emerald-300"/>Laboratório A/B</h3>
    <p className="mt-1 mb-4 text-[11px] leading-5 text-slate-400">Cada projeto testa uma coisa por vez (ex.: título com pergunta × sem pergunta). Os posts automáticos alternam entre a versão A e a B. Depois de 48 h de cada post, o Portal mede. Com 3 posts medidos de cada lado, o vencedor vira regra e a IA passa a usar sozinha. Diferença pequena é empate e não muda nada.</p>
    {erro && <div className="mb-3 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-200">{erro}</div>}
    {projetos === null ? <div className="flex items-center gap-2 py-6 text-xs text-slate-400"><Loader2 size={14} className="animate-spin"/>Carregando…</div>
      : projetos.length === 0 ? <div className="py-6 text-center text-xs text-slate-500">Nenhum teste ainda. O primeiro começa sozinho no próximo post automático de cada projeto (com o Botão Mestre ligado).</div>
      : <div className="space-y-3">{projetos.map((p) => <article key={p.id} className="rounded-2xl border border-slate-800 bg-slate-950/50 p-4 text-xs">
        <h4 className="text-sm font-black text-white">{projectNames[p.id] || p.id}</h4>
        {p.atual ? <div className="mt-2 text-slate-200">
          <div className="font-bold">🧪 Testando agora: {p.atual.nome}</div>
          <div className="text-slate-400">Versão A: {p.atual.A} · Versão B: {p.atual.B}</div>
          <div className="text-slate-400">Posts criados: A {p.atual.reservados?.A || 0} · B {p.atual.reservados?.B || 0} · desde {dataBR(p.atual.iniciadoEm)}</div>
          {p.andamento && <div className="mt-1 text-cyan-200">{p.andamento.texto}</div>}
        </div> : <div className="mt-2 text-slate-400">O próximo teste começa no próximo post automático.</div>}
        {p.regras?.length > 0 && <div className="mt-3">
          <div className="mb-1 flex items-center gap-1 text-[10px] font-black uppercase tracking-wider text-slate-500"><Trophy size={12}/>Regras provadas (a IA já aplica)</div>
          <ul className="space-y-1 text-emerald-200">{p.regras.map((r, i) => <li key={i}>✅ {r.texto}</li>)}</ul>
        </div>}
        {p.historico?.length > 0 && <details className="mt-3">
          <summary className="cursor-pointer text-[11px] font-bold text-cyan-300">Testes concluídos ({p.historico.length})</summary>
          <ul className="mt-2 space-y-2 text-slate-300">{p.historico.map((h, i) => <li key={i} className="rounded-lg border border-slate-800 p-2">
            <div className="text-slate-500">{dataBR(h.concluidoEm)} · {h.nome}</div>
            <div>{STATUS[h.resultado?.status] || h.resultado?.status}: {h.resultado?.texto}</div>
          </li>)}</ul>
        </details>}
      </article>)}</div>}
  </section>;
};
