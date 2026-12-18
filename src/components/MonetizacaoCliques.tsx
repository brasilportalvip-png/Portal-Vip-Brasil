import React, { useEffect, useState } from 'react';
import { Loader2, MousePointerClick } from 'lucide-react';
import { apiRequest } from '../lib/api';

interface Resumo {
  total7: number; total30: number; links: number;
  porProjeto: Array<{ projectId: string; c7: number; c30: number; links: number }>;
  porRede: Array<{ provider: string; c30: number }>;
  topPosts: Array<{ titulo: string; provider: string; projectId: string; cliques: number; destino: string }>;
}
const REDE: Record<string, string> = { facebook: 'Facebook', instagram: 'Instagram', youtube: 'YouTube', linkedin: 'LinkedIn', tiktok: 'TikTok' };

export const MonetizacaoCliques: React.FC<{ projectNames?: Record<string, string> }> = ({ projectNames = {} as Record<string, string> }) => {
  const [r, setR] = useState<Resumo | null>(null);
  const [erro, setErro] = useState('');
  useEffect(() => {
    apiRequest<Resumo>('/api/admin/monetizacao').then(setR).catch((e: any) => setErro(e?.message || 'Não foi possível carregar os cliques.'));
  }, []);

  return <section className="froc-panel" data-testid="monetizacao-cliques">
    <h3 className="froc-section-title flex items-center gap-2"><MousePointerClick size={16} className="text-emerald-300"/>Cliques dos posts (monetização)</h3>
    <p className="mt-1 mb-4 text-[11px] leading-5 text-slate-400">Os endereços dos posts saem como link curto do Portal (/ir/…). Quem clica vai direto para o site, e o Portal conta o clique por post, rede e projeto. Robôs de prévia (Facebook, WhatsApp, Google) não contam. Não guardamos nada de quem clicou. Só conta posts publicados depois desta atualização.</p>
    {erro && <div className="mb-3 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-200">{erro}</div>}
    {!r && !erro ? <div className="flex items-center gap-2 py-6 text-xs text-slate-400"><Loader2 size={14} className="animate-spin"/>Carregando…</div>
      : r && <div className="space-y-4 text-xs text-slate-200">
        <div className="grid grid-cols-3 gap-2">
          <div className="rounded-xl border border-slate-800 p-3"><div className="text-[10px] text-slate-500">Cliques em 7 dias</div><div className="text-xl font-black">{r.total7}</div></div>
          <div className="rounded-xl border border-slate-800 p-3"><div className="text-[10px] text-slate-500">Cliques em 30 dias</div><div className="text-xl font-black">{r.total30}</div></div>
          <div className="rounded-xl border border-slate-800 p-3"><div className="text-[10px] text-slate-500">Links rastreados</div><div className="text-xl font-black">{r.links}</div></div>
        </div>
        {r.links === 0 ? <p className="text-slate-400">Ainda não há posts publicados com link rastreado. Os próximos posts publicados (com o Botão Mestre ligado) já saem com o link do Portal.</p> : <>
          <div>
            <div className="mb-1 text-[10px] font-black uppercase tracking-wider text-slate-500">Por projeto (30 dias)</div>
            <ul className="space-y-1">{r.porProjeto.map((p) => <li key={p.projectId} className="flex justify-between gap-2"><span>{projectNames[p.projectId] || p.projectId || '—'}</span><span className="text-slate-400">{p.c30} clique(s) · {p.links} link(s)</span></li>)}</ul>
          </div>
          <div>
            <div className="mb-1 text-[10px] font-black uppercase tracking-wider text-slate-500">Por rede (30 dias)</div>
            <div className="flex flex-wrap gap-2">{r.porRede.map((x) => <span key={x.provider} className="rounded-full bg-slate-800 px-2 py-0.5">{REDE[x.provider] || x.provider}: {x.c30}</span>)}</div>
          </div>
          {r.topPosts.length > 0 && <div>
            <div className="mb-1 text-[10px] font-black uppercase tracking-wider text-slate-500">Posts que mais levaram gente aos sites</div>
            <ol className="space-y-1">{r.topPosts.map((t, i) => <li key={i}>{i + 1}. “{t.titulo || 'Sem título'}” <span className="text-slate-500">({REDE[t.provider] || t.provider}, {projectNames[t.projectId] || t.projectId}) · {t.cliques} clique(s)</span></li>)}</ol>
          </div>}
        </>}
      </div>}
  </section>;
};
