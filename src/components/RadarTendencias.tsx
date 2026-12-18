import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Loader2, Radar, RefreshCw, TrendingUp } from 'lucide-react';
import { apiRequest } from '../lib/api';

interface Oportunidade { projectId: string; tema: string; angulo: string; porque: string; forca: number; fonte: 'google_trends' | 'search_console' | 'youtube'; detalhe: string; url?: string; metodo: 'ia' | 'palavra_chave' }
interface Sinal { id: string; fonte: Oportunidade['fonte']; texto: string; detalhe: string; url?: string }
interface RadarDados { data: string; geradoEm: string; metodo: 'ia' | 'palavra_chave'; fontes: Record<string, number>; sinais: Sinal[]; oportunidades: Oportunidade[]; avisos: string[] }
interface Painel { status: any; radar: RadarDados | null }

const FONTE: Record<string, string> = { google_trends: 'Google Trends', search_console: 'Buscas no Google (Portal)', youtube: 'YouTube' };

const dataBR = (iso?: string) => {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
};

export const RadarTendencias: React.FC<{ projectNames?: Record<string, string> }> = ({ projectNames = {} as Record<string, string> }) => {
  const [painel, setPainel] = useState<Painel | null>(null);
  const [carregando, setCarregando] = useState(true);
  const [atualizando, setAtualizando] = useState(false);
  const [erro, setErro] = useState('');

  const carregar = useCallback(async () => {
    setCarregando(true);
    setErro('');
    try { setPainel(await apiRequest<Painel>('/api/admin/radar')); }
    catch (e: any) { setErro(e?.message || 'Não foi possível carregar o radar.'); }
    finally { setCarregando(false); }
  }, []);

  useEffect(() => { void carregar(); }, [carregar]);

  const atualizar = async () => {
    setAtualizando(true);
    setErro('');
    try { setPainel(await apiRequest<Painel>('/api/admin/radar/atualizar', { method: 'POST', body: {}, timeoutMs: 180_000 })); }
    catch (e: any) { setErro(e?.message || 'Falha ao atualizar o radar agora.'); }
    finally { setAtualizando(false); }
  };

  const r = painel?.radar;
  const porProjeto = new Map<string, Oportunidade[]>();
  for (const o of r?.oportunidades || []) porProjeto.set(o.projectId, [...(porProjeto.get(o.projectId) || []), o]);
  const topSinais = (r?.sinais || []).filter((s) => s.fonte !== 'youtube').slice(0, 12);

  return <section className="froc-panel" data-testid="radar-tendencias">
    <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
      <div>
        <h3 className="froc-section-title flex items-center gap-2"><Radar size={16} className="text-amber-300"/>Radar de tendências</h3>
        <p className="mt-1 text-[11px] leading-5 text-slate-400">Todo dia, a partir das 7h, o radar olha o Google Trends Brasil, as buscas do Google que chegam ao Portal e os vídeos recentes do YouTube de cada nicho. A IA só liga ao projeto o que tem relação de verdade e nunca usa tragédia como gancho. Os próximos posts usam esses assuntos sozinhos.</p>
      </div>
      <button onClick={atualizar} disabled={atualizando} className="inline-flex min-h-[40px] items-center gap-2 rounded-xl border border-amber-400/30 bg-amber-500/10 px-4 py-2 text-xs font-bold text-amber-200 disabled:opacity-60">
        {atualizando ? <Loader2 size={14} className="animate-spin"/> : <RefreshCw size={14}/>}{atualizando ? 'Atualizando…' : 'Atualizar radar agora'}
      </button>
    </div>

    {r && <div className="mb-4 text-[10px] text-slate-500">
      Atualizado: {dataBR(r.geradoEm)} · {r.metodo === 'ia' ? 'escolhido pela IA' : 'por palavra-chave (sem IA)'} · sinais: {FONTE.google_trends} {r.fontes?.google_trends ?? 0}, {FONTE.search_console} {r.fontes?.search_console ?? 0}, {FONTE.youtube} {r.fontes?.youtube ?? 0}
    </div>}

    {erro && <div className="mb-4 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-200">{erro}</div>}
    {r?.avisos?.length ? <div className="mb-4 space-y-1 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-100">
      {r.avisos.map((a) => <div key={a} className="flex items-start gap-2"><AlertTriangle size={13} className="mt-0.5 shrink-0"/>{a}</div>)}
    </div> : null}

    {carregando ? <div className="flex items-center gap-2 py-8 text-xs text-slate-400"><Loader2 size={14} className="animate-spin"/>Carregando…</div>
      : !r ? <div className="py-8 text-center text-xs text-slate-500">O radar ainda não rodou. Ele roda sozinho a partir das 7h ou agora pelo botão acima.</div>
      : <div className="space-y-4">
        {porProjeto.size === 0 && <p className="text-xs text-slate-400">Hoje nenhum assunto em alta tem ligação real com os projetos. É normal: popularidade não é oportunidade. Os posts seguem com o tema padrão.</p>}
        {[...porProjeto.entries()].map(([pid, ops]) => <article key={pid} className="rounded-2xl border border-slate-800 bg-slate-950/50 p-4">
          <h4 className="text-sm font-black text-white">{projectNames[pid] || pid}</h4>
          <ul className="mt-2 space-y-3">{ops.map((o, i) => <li key={i} className="text-xs text-slate-200">
            <div className="flex flex-wrap items-center gap-2">
              <TrendingUp size={13} className="text-amber-300"/>
              <span className="font-bold">{o.tema}</span>
              <span className="rounded-full bg-slate-800 px-2 py-0.5 text-[10px] text-slate-300">{FONTE[o.fonte] || o.fonte}</span>
              <span className="text-[10px] text-amber-300">{'★'.repeat(Math.max(1, Math.min(5, o.forca)))}</span>
            </div>
            <div className="mt-1 text-slate-300">Como usar: {o.angulo}</div>
            {o.porque && <div className="text-slate-500">Por quê: {o.porque}</div>}
            <div className="text-[10px] text-slate-500">{o.detalhe}{o.url ? <> · <a href={o.url} target="_blank" rel="noopener noreferrer" className="text-cyan-300 underline">ver fonte</a></> : null}</div>
          </li>)}</ul>
        </article>)}
        {topSinais.length > 0 && <details>
          <summary className="cursor-pointer text-[11px] font-bold text-cyan-300">Tudo o que está em alta hoje ({topSinais.length})</summary>
          <ul className="mt-2 space-y-1 text-[11px] text-slate-400">{topSinais.map((s) => <li key={s.id}>• {s.texto} <span className="text-slate-600">({FONTE[s.fonte]}, {s.detalhe})</span></li>)}</ul>
        </details>}
      </div>}
  </section>;
};
