import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Loader2, RefreshCw, ScanSearch } from 'lucide-react';
import { apiRequest } from '../lib/api';

interface Descoberta { noticiaId: string; link: string; data: string; plataforma: string; titulo: string; oQueMudou: string; impacto: string; recomendacao: string; tipo?: string; confianca: string; relevancia: number }
interface Painel {
  status: any;
  fontes: Array<{ id: string; nome: string; url: string; noticias: number | null }>;
  descobertas: Descoberta[];
  ativas: string[];
  ultimasNoticias: Array<{ id: string; titulo: string; link: string; data: string; fonte: string }>;
  avisos: string[];
  atualizadoEm: string | null;
}

const PLAT: Record<string, string> = { facebook: 'Facebook', instagram: 'Instagram', youtube: 'YouTube', google: 'Google', whatsapp: 'WhatsApp', threads: 'Threads', geral: 'Geral' };
const dataBR = (iso?: string | null) => {
  const d = iso ? new Date(iso) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' }) : '—';
};

export const InvestigadorAlgoritmos: React.FC = () => {
  const [p, setP] = useState<Painel | null>(null);
  const [carregando, setCarregando] = useState(true);
  const [rodando, setRodando] = useState(false);
  const [erro, setErro] = useState('');

  const carregar = useCallback(async () => {
    setCarregando(true); setErro('');
    try { setP(await apiRequest<Painel>('/api/admin/investigador')); }
    catch (e: any) { setErro(e?.message || 'Não foi possível carregar o investigador.'); }
    finally { setCarregando(false); }
  }, []);
  useEffect(() => { void carregar(); }, [carregar]);

  const atualizar = async () => {
    setRodando(true); setErro('');
    try { setP(await apiRequest<Painel>('/api/admin/investigador/atualizar', { method: 'POST', body: {}, timeoutMs: 180_000 })); }
    catch (e: any) { setErro(e?.message || 'Falha ao investigar agora.'); }
    finally { setRodando(false); }
  };

  const ativas = new Set(p?.ativas || []);

  return <section className="froc-panel" data-testid="investigador-algoritmos">
    <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
      <div>
        <h3 className="froc-section-title flex items-center gap-2"><ScanSearch size={16} className="text-violet-300"/>Investigador de algoritmos</h3>
        <p className="mt-1 text-[11px] leading-5 text-slate-400">Todo dia, a partir das 8h, o Portal lê os canais oficiais da Meta (Facebook, Instagram, WhatsApp, Threads), do YouTube e do Google. A IA separa só o que muda o alcance, os formatos e as regras para quem publica. Toda descoberta tem fonte, data e grau de confiança. As recomendações em vigor entram sozinhas nos próximos posts.</p>
      </div>
      <button onClick={atualizar} disabled={rodando} className="inline-flex min-h-[40px] items-center gap-2 rounded-xl border border-violet-400/30 bg-violet-500/10 px-4 py-2 text-xs font-bold text-violet-200 disabled:opacity-60">
        {rodando ? <Loader2 size={14} className="animate-spin"/> : <RefreshCw size={14}/>}{rodando ? 'Investigando…' : 'Investigar agora'}
      </button>
    </div>
    {p && <div className="mb-3 text-[10px] text-slate-500">Atualizado: {dataBR(p.atualizadoEm)} · {p.fontes.map((f) => `${f.nome.split(' (')[0]}: ${f.noticias ?? '—'} notícia(s) recentes`).join(' · ')}</div>}
    {erro && <div className="mb-3 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-200">{erro}</div>}
    {p?.avisos?.length ? <div className="mb-3 space-y-1 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-100">{p.avisos.map((a) => <div key={a} className="flex items-start gap-2"><AlertTriangle size={13} className="mt-0.5 shrink-0"/>{a}</div>)}</div> : null}
    {carregando ? <div className="flex items-center gap-2 py-6 text-xs text-slate-400"><Loader2 size={14} className="animate-spin"/>Carregando…</div>
      : !p?.descobertas?.length ? <div className="py-6 text-center text-xs text-slate-500">{p?.atualizadoEm ? 'Nenhuma novidade oficial recente muda algo para quem publica. É normal em semanas calmas.' : 'O investigador ainda não rodou. Ele roda sozinho a partir das 8h ou agora pelo botão.'}</div>
      : <ul className="space-y-3">{p.descobertas.slice(0, 15).map((d) => <li key={d.noticiaId} className="rounded-2xl border border-slate-800 bg-slate-950/50 p-3 text-xs text-slate-200">
        <div className="flex flex-wrap items-center gap-2">
          <span className="rounded-full bg-slate-800 px-2 py-0.5 text-[10px]">{PLAT[d.plataforma] || d.plataforma}</span>
          <span className={d.confianca === 'confirmado_oficial' ? 'text-[10px] text-emerald-300' : 'text-[10px] text-amber-300'}>{d.confianca === 'confirmado_oficial' ? '✔ confirmado pela empresa' : '≈ indício'}</span>
          <span className="text-[10px] text-violet-300">{'★'.repeat(Math.max(1, Math.min(5, d.relevancia)))}</span>
          {ativas.has(d.noticiaId) && <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-bold text-emerald-300">aplicando nos posts</span>}
        </div>
        <div className="mt-1 font-bold">{d.titulo}</div>
        <div className="text-slate-300">O que mudou: {d.oQueMudou}</div>
        {d.impacto && <div className="text-slate-400">Impacto: {d.impacto}</div>}
        {d.recomendacao && (d.tipo === 'post'
          ? <div className="text-cyan-200">👉 Nos posts: {d.recomendacao}</div>
          : <div className="text-amber-200">🧑‍💻 Para você fazer (não entra nos posts): {d.recomendacao}</div>)}
        <div className="text-[10px] text-slate-500">{dataBR(d.data)} · <a href={d.link} target="_blank" rel="noopener noreferrer" className="text-cyan-300 underline">fonte oficial</a></div>
      </li>)}</ul>}
  </section>;
};
