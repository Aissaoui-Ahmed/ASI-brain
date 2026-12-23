import { assertHttpServiceUrl } from './httpUrl';

export type ProviderId =
  | 'ollama' | 'lmStudio' | 'jan' | 'llamaCpp' | 'vllm' | 'sglang' | 'mlxLm'
  | 'dockerModelRunner' | 'lemonade' | 'unslothDesktop' | 'atomicChat'
  | 'llamaServer' | 'customOpenAI';

export interface ProviderPreset {
  id: ProviderId;
  label: string;
  protocol: 'ollama' | 'openai';
  endpoint: string;
  apiPrefix?: string;
  note: string;
}

export const providers: ProviderPreset[] = [
  { id: 'ollama', label: 'Ollama', protocol: 'ollama', endpoint: 'http://127.0.0.1:11434', note: 'Native Ollama API; embeddings use the selected Ollama embedding model.' },
  { id: 'lmStudio', label: 'LM Studio', protocol: 'openai', endpoint: 'http://127.0.0.1:1234/v1', apiPrefix: '/v1', note: 'OpenAI-compatible local server.' },
  { id: 'jan', label: 'Jan', protocol: 'openai', endpoint: 'http://127.0.0.1:1337/v1', apiPrefix: '/v1', note: 'OpenAI-compatible local API server.' },
  { id: 'llamaCpp', label: 'llama.cpp server', protocol: 'openai', endpoint: 'http://127.0.0.1:8080/v1', apiPrefix: '/v1', note: 'OpenAI-compatible llama-server. Embeddings require a model/server configured for embedding.' },
  { id: 'vllm', label: 'vLLM', protocol: 'openai', endpoint: 'http://127.0.0.1:8000/v1', apiPrefix: '/v1', note: 'OpenAI-compatible server; model and embeddings depend on your serving configuration.' },
  { id: 'sglang', label: 'SGLang', protocol: 'openai', endpoint: 'http://127.0.0.1:30000/v1', apiPrefix: '/v1', note: 'OpenAI-compatible server; model and embeddings depend on your serving configuration.' },
  { id: 'mlxLm', label: 'MLX LM', protocol: 'openai', endpoint: 'http://127.0.0.1:8080/v1', apiPrefix: '/v1', note: 'Uses the OpenAI-compatible mlx_lm server. Embedding support depends on your setup.' },
  { id: 'dockerModelRunner', label: 'Docker Model Runner', protocol: 'openai', endpoint: 'http://127.0.0.1:12434/engines/v1', apiPrefix: '/engines/v1', note: 'OpenAI-compatible API; use a namespaced model ID such as ai/model-name.' },
  { id: 'lemonade', label: 'Lemonade', protocol: 'openai', endpoint: 'http://127.0.0.1:13305/api/v1', apiPrefix: '/api/v1', note: 'OpenAI-compatible server. Configure an API key only if Lemonade authentication is enabled.' },
  { id: 'unslothDesktop', label: 'Unsloth Desktop', protocol: 'openai', endpoint: '', apiPrefix: '/v1', note: 'Use the server base URL and API key shown in Unsloth Settings → API.' },
  { id: 'atomicChat', label: 'Atomic Chat', protocol: 'openai', endpoint: 'http://127.0.0.1:1337/v1', apiPrefix: '/v1', note: 'OpenAI-compatible local server.' },
  { id: 'llamaServer', label: 'Llama model server (OpenAI-compatible)', protocol: 'openai', endpoint: 'http://127.0.0.1:8080/v1', apiPrefix: '/v1', note: 'Llama is a model family; connect to the server application running it.' },
  { id: 'customOpenAI', label: 'Custom OpenAI-compatible server', protocol: 'openai', endpoint: '', apiPrefix: '/v1', note: 'Enter the API base URL for another local server or gateway.' }
];

export function getProvider(id: string): ProviderPreset {
  const provider = providers.find(candidate => candidate.id === id);
  if (!provider) throw new Error('No local model provider is selected. Open the Superintelligence panel → Models tab and choose a local LLM first.');
  return provider;
}

export function endpointFor(id: string, override: string, legacyOllamaEndpoint = ''): string {
  const preset = getProvider(id);
  const configured = override.trim() || (preset.id === 'ollama' ? legacyOllamaEndpoint.trim() : '');
  const endpoint = configured || preset.endpoint;
  if (!endpoint) throw new Error(`Set the API base URL for ${preset.label} in Superintelligence settings.`);
  // Users often paste a complete OpenAI route (for example /v1/chat/completions)
  // into the endpoint field. Store/use only the API base to avoid requests such
  // as /v1/chat/completions/v1/models.
  const normalized = endpoint.replace(/\/+$/, '').replace(/\/(?:chat\/completions|completions|models|embeddings|api\/chat|api\/embed|api\/tags)$/i, '');
  const prefix = preset.apiPrefix;
  let resolved = normalized;
  if (preset.protocol === 'openai' && prefix && !normalized.endsWith(prefix)) {
    try {
      const pathname = new URL(normalized).pathname.replace(/\/+$/, '');
      resolved = pathname && pathname !== '' && preset.id === 'customOpenAI' ? normalized : `${normalized}${prefix}`;
    } catch {
      resolved = `${normalized}${prefix}`;
    }
  }
  assertHttpServiceUrl(resolved, `${preset.label} endpoint`);
  return resolved;
}
