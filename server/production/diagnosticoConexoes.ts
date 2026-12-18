/**
 * Diagnóstico das conexões usadas pelo Aprendizado e pelo Radar.
 * Mostra, em português simples, o que a Meta, o Google e o YouTube realmente liberaram,
 * consultando as próprias plataformas (não o que o Portal acha que pediu).
 * Nunca devolve tokens ou chaves: só nomes de permissões, e-mails públicos de conta de serviço e URLs.
 */
import { config } from '../config/index.js';
import { COLLECTIONS, firestore } from './store.js';
import { ensureValidSocialAccessToken } from './social.js';
import {
  defaultSearchConsoleSiteUrl, listSearchConsoleSitesForDiagnostics, searchConsoleGoogleProject, searchConsoleServiceAccountEmail
} from './googleSearchConsole.js';
import { sanitizeSecretText } from './aiErrorDiagnostic.js';

export interface ItemDiagnostico { area: string; ok: boolean; titulo: string; detalhe: string; acao?: string }

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;
let fetchImpl: FetchLike = (input, init) => fetch(input, init);
export function setDiagnosticoFetchForTesting(fn: FetchLike | null): void { fetchImpl = fn || ((i, n) => fetch(i, n)); }

const normalizaSite = (s: string) => s.replace(/\/+$/, '').toLowerCase();

async function conexoes(provider: string): Promise<any[]> {
  const snap = await firestore().collection(COLLECTIONS.socialConnections).where('provider', '==', provider).limit(10).get();
  return snap.docs.map((d: any) => ({ id: d.id, ...d.data() }));
}

/** Escopos reais do token, perguntando à Meta (debug_token com o token do app). */
async function escoposMeta(token: string): Promise<{ ok: boolean; escopos: string[]; tipo?: string; valido?: boolean; erro?: string }> {
  const { clientId, clientSecret } = config.social.meta;
  if (!clientId || !clientSecret) return { ok: false, escopos: [], erro: 'META_APP_ID / META_APP_SECRET ausentes na Vercel.' };
  const url = `https://graph.facebook.com/${config.social.meta.graphVersion}/debug_token?input_token=${encodeURIComponent(token)}&access_token=${encodeURIComponent(`${clientId}|${clientSecret}`)}`;
  try {
    const res = await fetchImpl(url);
    const json: any = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, escopos: [], erro: sanitizeSecretText(json?.error?.message || `HTTP ${res.status}`).slice(0, 200) };
    const d = json?.data || {};
    return { ok: true, escopos: Array.isArray(d.scopes) ? d.scopes.map(String) : [], tipo: String(d.type || ''), valido: d.is_valid !== false };
  } catch (error) {
    return { ok: false, escopos: [], erro: sanitizeSecretText(error).slice(0, 200) };
  }
}

export async function diagnosticarConexoes(): Promise<{ geradoEm: string; itens: ItemDiagnostico[] }> {
  const itens: ItemDiagnostico[] = [];
  const flag = process.env.META_FACEBOOK_READ_USER_CONTENT === '1';

  // 1. Variável da Vercel
  itens.push(flag
    ? { area: 'Facebook', ok: true, titulo: 'Variável META_FACEBOOK_READ_USER_CONTENT = 1', detalhe: 'O Portal está pedindo a permissão de leitura no login do Facebook.' }
    : { area: 'Facebook', ok: false, titulo: 'Variável META_FACEBOOK_READ_USER_CONTENT não está ativa', detalhe: 'O servidor não enxerga essa variável com o valor 1, então o login do Facebook ainda não pede a permissão de leitura.', acao: 'Na Vercel: Settings > Environment Variables > META_FACEBOOK_READ_USER_CONTENT = 1 (marcar Production) e depois Deployments > ... > Redeploy.' });

  // 2. Conexão do Facebook e permissões reais
  const fb = (await conexoes('facebook')).filter((c) => !c.status || c.status === 'connected');
  if (!fb.length) {
    itens.push({ area: 'Facebook', ok: false, titulo: 'Facebook não conectado', detalhe: 'Nenhuma Página do Facebook conectada.', acao: 'Portal > Redes Sociais > conectar Facebook.' });
  } else {
    for (const c of fb.slice(0, 3)) {
      let token = '';
      try { token = await ensureValidSocialAccessToken(c.id); } catch (error) {
        itens.push({ area: 'Facebook', ok: false, titulo: `Página ${c.accountName || c.accountId || c.id}`, detalhe: sanitizeSecretText(error).slice(0, 200), acao: 'Portal > Redes Sociais > reconectar Facebook.' });
        continue;
      }
      const meta = await escoposMeta(token);
      const conectadoEm = String(c.connectedAt || c.updatedAt || '').slice(0, 16).replace('T', ' ');
      if (!meta.ok) {
        itens.push({ area: 'Facebook', ok: false, titulo: `Página ${c.accountName || c.accountId}`, detalhe: `Não consegui perguntar à Meta quais permissões o token tem: ${meta.erro}` });
        continue;
      }
      const tem = meta.escopos.includes('pages_read_user_content');
      itens.push(tem
        ? { area: 'Facebook', ok: true, titulo: `Página ${c.accountName || c.accountId}: leitura liberada`, detalhe: `A Meta confirma a permissão pages_read_user_content (conectada em ${conectadoEm || '—'}).` }
        : {
            area: 'Facebook', ok: false,
            titulo: `Página ${c.accountName || c.accountId}: a Meta NÃO liberou a leitura`,
            detalhe: `Permissões que a Meta deu a este token: ${meta.escopos.join(', ') || '(nenhuma informada)'}. Conectada em ${conectadoEm || '—'}.`,
            acao: flag
              ? 'A variável já está ativa: reconecte o Facebook no Portal (Redes Sociais). Na tela da Meta, clique em "Editar acesso" e deixe todas as permissões marcadas. Se a Meta mostrar erro, a permissão ainda não foi adicionada ao caso de uso do app.'
              : 'Primeiro ative a variável na Vercel (item acima) e faça o Redeploy; depois reconecte o Facebook.'
          });
    }
  }

  // 3. Search Console
  const email = searchConsoleServiceAccountEmail();
  const alvo = defaultSearchConsoleSiteUrl();
  const sc = await listSearchConsoleSitesForDiagnostics();
  // Projeto do Google Cloud da conta de serviço (parte do e-mail, não é segredo).
  const projetoGoogle = searchConsoleGoogleProject();
  if (!sc.ok && /has not been used|is disabled|SERVICE_DISABLED|accessNotConfigured/i.test(sc.error || '')) {
    itens.push({ area: 'Search Console', ok: false, titulo: 'A API do Search Console está desligada no Google Cloud', detalhe: `O Google recusou porque a API "Google Search Console API" não está ativada no projeto do Firebase${projetoGoogle ? ` (${projetoGoogle})` : ''}.`, acao: `Abra https://console.cloud.google.com/apis/library/searchconsole.googleapis.com${projetoGoogle ? `?project=${projetoGoogle}` : ''} , clique em "Ativar" e espere 5 minutos.` });
  } else if (!sc.ok) {
    itens.push({ area: 'Search Console', ok: false, titulo: 'Conta de serviço não conseguiu entrar no Google', detalhe: sc.error || 'Erro desconhecido.' });
  } else if (!sc.sites.length) {
    itens.push({ area: 'Search Console', ok: false, titulo: 'A conta de serviço não tem acesso a nenhuma propriedade', detalhe: `O Google diz que ${email || 'a conta de serviço'} não foi adicionado em nenhuma propriedade do Search Console.`, acao: `Search Console > propriedade ${alvo} > Configurações > Usuários e permissões > Adicionar usuário > ${email} > Restrito.` });
  } else {
    const achou = sc.sites.find((s) => normalizaSite(s.siteUrl) === normalizaSite(alvo));
    itens.push(achou
      ? { area: 'Search Console', ok: true, titulo: `Acesso à propriedade ${achou.siteUrl}`, detalhe: `Nível: ${achou.permissionLevel}. O radar já pode ler as buscas.` }
      : { area: 'Search Console', ok: false, titulo: `Acesso dado em outra propriedade`, detalhe: `A conta enxerga: ${sc.sites.map((s) => s.siteUrl).join(', ')}. O Portal procura ${alvo}.`, acao: 'Me mande este print: eu ajusto o endereço da propriedade no Portal.' });
  }

  // 4. YouTube
  const yt = (await conexoes('youtube')).filter((c) => !c.status || c.status === 'connected');
  if (!yt.length) {
    itens.push({ area: 'YouTube', ok: false, titulo: 'YouTube não conectado', detalhe: 'Nenhum canal do YouTube conectado.', acao: 'Portal > Redes Sociais > conectar YouTube.' });
  } else {
    const c = yt[0];
    const escopos: string[] = Array.isArray(c.scopes) ? c.scopes : [];
    const leitura = escopos.some((s) => s.includes('youtube.readonly'));
    itens.push(leitura
      ? { area: 'YouTube', ok: true, titulo: `Canal ${c.accountName || ''}: leitura liberada`, detalhe: 'Permissão youtube.readonly presente.' }
      : { area: 'YouTube', ok: false, titulo: `Canal ${c.accountName || ''}: falta a permissão de leitura`, detalhe: `Permissões guardadas: ${escopos.join(', ') || '(nenhuma)'}.`, acao: 'Portal > Redes Sociais > desconectar o YouTube e conectar de novo, aceitando todas as permissões na tela do Google.' });
  }

  return { geradoEm: new Date().toISOString(), itens };
}
