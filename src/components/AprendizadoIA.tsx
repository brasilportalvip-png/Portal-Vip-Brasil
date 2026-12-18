import React, { useCallback, useEffect, useState } from 'react';
import { Brain, History, Loader2, RefreshCw, Trophy, AlertTriangle, Stethoscope } from 'lucide-react';
import { apiRequest } from '../lib/api';

interface Licao { chave: string; texto: string; fator: number }
interface Melhor { titulo: string; inicio: string; rede: string; formato: string; pontos: number }
interface ProjetoAprendizado {
  id: string;
  status: 'aprendendo' | 'pronto';
  amostras: number;
  minimo: number;
  licoes: Licao[];
  melhores: Melhor[];
  porRede: Record<string, { posts: number; curtidas: number; comentarios: number; compartilhamentos: number; visualizacoes: number }>;
  atualizadoEm?: string;
  historico?: Array<{ em: string; entrou: string[]; saiu: string[]; amostras: number }>;
}
interface Painel { status: any; projetos: ProjetoAprendizado[] }

const REDE_NOME: Record<string, string> = { facebook: 'Facebook', instagram: 'Instagram', youtube: 'YouTube' };

const dataBR = (iso?: string) => {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
};

export const AprendizadoIA: React.FC<{ projectNames?: Record<string, string> }> = ({ projectNames = {} as Record<string, string> }) => {
  const [painel, setPainel] = useState<Painel | null>(null);
  const [carregando, setCarregando] = useState(true);
  const [coletando, setColetando] = useState(false);
  const [erro, setErro] = useState('');
  const [diag, setDiag] = useState<{ geradoEm: string; itens: Array<{ area: string; ok: boolean; titulo: string; detalhe: string; acao?: string }> } | null>(null);
  const [diagnosticando, setDiagnosticando] = useState(false);

  const carregar = useCallback(async () => {
    setCarregando(true);
    setErro('');
    try { setPainel(await apiRequest<Painel>('/api/admin/aprendizado')); }
    catch (e: any) { setErro(e?.message || 'Não foi possível carregar o aprendizado.'); }
    finally { setCarregando(false); }
  }, []);

  useEffect(() => { void carregar(); }, [carregar]);

  const coletarAgora = async () => {
    setColetando(true);
    setErro('');
    try { setPainel(await apiRequest<Painel>('/api/admin/aprendizado/coletar', { method: 'POST', body: {}, timeoutMs: 120_000 })); }
    catch (e: any) { setErro(e?.message || 'Falha ao ler os resultados agora.'); }
    finally { setColetando(false); }
  };

  const diagnosticar = async () => {
    setDiagnosticando(true);
    setErro('');
    try { setDiag(await apiRequest('/api/admin/diagnostico-conexoes', { timeoutMs: 60_000 })); }
    catch (e: any) { setErro(e?.message || 'Falha ao rodar o diagnóstico.'); }
    finally { setDiagnosticando(false); }
  };

  const avisos: string[] = Array.isArray(painel?.status?.avisos) ? painel!.status.avisos : [];
  const motivos: Array<{ rede: string; erro: string; vezes: number }> = Array.isArray(painel?.status?.motivosFalha) ? painel!.status.motivosFalha : [];

  return <section className="froc-panel" data-testid="aprendizado-ia">
    <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
      <div>
        <h3 className="froc-section-title flex items-center gap-2"><Brain size={16} className="text-fuchsia-300"/>Aprendizado da IA (resultados reais)</h3>
        <p className="mt-1 text-[11px] leading-5 text-slate-400">A cada 3 horas o Portal lê curtidas, comentários e visualizações dos posts no Facebook, Instagram e YouTube. A IA compara os posts entre si e muda sozinha os próximos. Só vira regra o que tem evidência (mínimo de 6 posts medidos e 3 de cada lado).</p>
      </div>
      <button onClick={coletarAgora} disabled={coletando} className="inline-flex min-h-[40px] items-center gap-2 rounded-xl border border-fuchsia-400/30 bg-fuchsia-500/10 px-4 py-2 text-xs font-bold text-fuchsia-200 disabled:opacity-60">
        {coletando ? <Loader2 size={14} className="animate-spin"/> : <RefreshCw size={14}/>}{coletando ? 'Lendo as redes…' : 'Ler resultados agora'}
      </button>
      <button onClick={diagnosticar} disabled={diagnosticando} className="inline-flex min-h-[40px] items-center gap-2 rounded-xl border border-cyan-400/30 bg-cyan-500/10 px-4 py-2 text-xs font-bold text-cyan-200 disabled:opacity-60">
        {diagnosticando ? <Loader2 size={14} className="animate-spin"/> : <Stethoscope size={14}/>}{diagnosticando ? 'Perguntando às redes…' : 'Diagnóstico das conexões'}
      </button>
    </div>

    <div className="mb-4 text-[10px] text-slate-500">
      Última leitura: {dataBR(painel?.status?.finishedAt || painel?.status?.lastRunAt)}
      {painel?.status?.ran ? ` · ${painel.status.lidos ?? 0} leitura(s), ${painel.status.falhas ?? 0} falha(s)` : ''}
    </div>

    {erro && <div className="mb-4 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-200">{erro}</div>}
    {avisos.length > 0 && <div className="mb-4 space-y-1 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-100">
      {avisos.map((a) => <div key={a} className="flex items-start gap-2"><AlertTriangle size={13} className="mt-0.5 shrink-0"/>{a}</div>)}
    </div>}

    {diag && <div className="mb-4 space-y-2 rounded-xl border border-cyan-500/30 bg-slate-950/60 p-3 text-xs" data-testid="diagnostico">
      <div className="font-bold text-cyan-200">Diagnóstico das conexões (resposta das próprias plataformas)</div>
      {diag.itens.map((it, i) => <div key={i} className={it.ok ? 'text-emerald-200' : 'text-rose-100'}>
        <div className="font-semibold">{it.ok ? '✅' : '❌'} {it.area}: {it.titulo}</div>
        <div className="text-slate-300">{it.detalhe}</div>
        {it.acao && <div className="text-amber-200">👉 {it.acao}</div>}
      </div>)}
    </div>}

    {motivos.length > 0 && <div className="mb-4 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-100" data-testid="motivos-falha">
      <div className="mb-1 font-bold">Por que a leitura falhou (mande um print disto):</div>
      {motivos.map((m, i) => <div key={i}>• {REDE_NOME[m.rede] || m.rede} ({m.vezes}x): {m.erro}</div>)}
    </div>}

    {carregando ? <div className="flex items-center gap-2 py-8 text-xs text-slate-400"><Loader2 size={14} className="animate-spin"/>Carregando…</div>
      : !painel?.projetos?.length ? <div className="py-8 text-center text-xs text-slate-500">Ainda não há posts publicados com resultado medido. Assim que o Portal publicar no Facebook, Instagram ou YouTube, a IA começa a medir.</div>
      : <div className="space-y-4">{painel.projetos.map((p) => <article key={p.id} className="rounded-2xl border border-slate-800 bg-slate-950/50 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="text-sm font-black text-white">{projectNames[p.id] || p.id}</h4>
          <span className={p.status === 'pronto' ? 'rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-bold text-emerald-300' : 'rounded-full bg-slate-700/40 px-2 py-0.5 text-[10px] font-bold text-slate-300'}>
            {p.status === 'pronto' ? `Aplicando lições · ${p.amostras} posts medidos` : `Aprendendo · ${p.amostras}/${p.minimo} posts medidos`}
          </span>
        </div>

        <div className="mt-3 grid gap-2 sm:grid-cols-3">{Object.entries((p.porRede || {}) as ProjetoAprendizado['porRede']).map(([rede, r]) => <div key={rede} className="rounded-xl border border-slate-800 p-3 text-[11px] text-slate-300">
          <div className="font-bold text-slate-100">{REDE_NOME[rede] || rede} · {r.posts} post(s)</div>
          <div>❤ {r.curtidas.toLocaleString('pt-BR')} · 💬 {r.comentarios.toLocaleString('pt-BR')}{r.compartilhamentos ? ` · ↗ ${r.compartilhamentos.toLocaleString('pt-BR')}` : ''}{r.visualizacoes ? ` · ▶ ${r.visualizacoes.toLocaleString('pt-BR')}` : ''}</div>
        </div>)}</div>

        {p.licoes?.length > 0 && <div className="mt-3">
          <div className="mb-1 text-[10px] font-black uppercase tracking-wider text-slate-500">O que a IA aprendeu e já está aplicando</div>
          <ul className="space-y-1 text-xs text-slate-200">{p.licoes.map((l) => <li key={l.chave}>✅ {l.texto}</li>)}</ul>
        </div>}
        {p.status === 'pronto' && !p.licoes?.length && <p className="mt-3 text-xs text-slate-400">Nenhuma diferença forte o bastante ainda. A IA não inventa regra sem evidência; continua medindo.</p>}

        {p.melhores?.length > 0 && <div className="mt-3">
          <div className="mb-1 flex items-center gap-1 text-[10px] font-black uppercase tracking-wider text-slate-500"><Trophy size={12}/>Posts que mais engajaram (servem de modelo)</div>
          <ol className="space-y-1 text-xs text-slate-300">{p.melhores.map((m, i) => <li key={i}>{i + 1}. “{m.titulo}” <span className="text-slate-500">({REDE_NOME[m.rede] || m.rede}, {m.pontos} pts)</span></li>)}</ol>
        </div>}

        {p.historico && p.historico.length > 0 && <details className="mt-3">
          <summary className="flex cursor-pointer items-center gap-1 text-[11px] font-bold text-cyan-300"><History size={12}/>O que mudou ({p.historico.length})</summary>
          <ul className="mt-2 space-y-2 text-[11px] text-slate-300">{p.historico.map((h, i) => <li key={i} className="rounded-lg border border-slate-800 p-2">
            <div className="text-slate-500">{dataBR(h.em)} · {h.amostras} posts medidos</div>
            {h.entrou.map((t) => <div key={'+' + t}>➕ Passou a aplicar: {t}</div>)}
            {h.saiu.map((t) => <div key={'-' + t}>➖ Deixou de aplicar: {t}</div>)}
          </li>)}</ul>
        </details>}
      </article>)}</div>}
  </section>;
};
