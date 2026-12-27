# Processo Técnico Completo de Extração de Dados de Documentos

Este documento descreve, passo a passo, a arquitetura, as validações, o pré-processamento de arquivos, o fluxo de inteligência artificial, a tolerância a falhas e o pós-processamento utilizados pelo sistema para extrair dados estruturados de documentos imobiliários.

---

## 1. Visão Geral do Fluxo (End-to-End)

O pipeline de extração transforma arquivos heterogêneos enviados pelo usuário (PDFs, imagens, arquivos Word e texto) em um objeto estruturado (`ExtractionResult`) pronto para conferência cadastral, cálculo de comissões, rateio em cascata, geração de contratos e persistência em banco de dados.

```text
[1. Entrada / Upload]
   (Proposta, Ficha, RG, CPF, Residência, Estado Civil, Docs Extras ou Google Drive)
        │
        ▼
[2. Validação Inicial no Cliente]
   • Bloqueio de arquivos vazios (0 bytes)
   • Validação de extensões suportadas (.pdf, .png, .jpg, .jpeg, .webp, .gif, .txt, .docx, .doc)
        │
        ▼
[3. Pré-Processamento e Normalização de Mídia]
   ├── PDFs + JPG + PNG ──► Otimização de imagem (máx. 1600px, JPEG 82%, fundo branco)
   │                        + Mesclagem em um PDF único master (pdf-lib)
   ├── DOCX / DOC       ──► Extração de texto bruto via mammoth ──► Base64 (text/plain)
   └── WEBP / GIF / TXT ──► Conversão direta para Base64 (inlineData individual)
        │
        ▼
[4. Requisição ao Backend (POST /api/gemini/extract)]
   • Envio de parts[] (PDF master + anexos individuais + Prompt "Analista de Cadastro R&J")
   • Envio do schema estruturado obrigatório (EXTRACTION_SCHEMA)
        │
        ▼
[5. Orquestração e Failover no Servidor (server.ts)]
   • Seleção dinâmica de modelo + Cooldown de cota (45 min para 429)
   • Timeout adaptativo (35s padrão / 70s se payload > 1,5 MB Base64)
   • Failover automático entre modelos candidatos + Retentativa final
        │
        ▼
[6. Parsing, Reparo de JSON e Pós-Processamento]
   • JSON.parse() com fallback automático via jsonrepair() para respostas truncadas
   • Atualização do estado (result) e status dos documentos
   • Disparo automático de simulação financeira, rateio e regras do empreendimento
```

---

## 2. Fontes de Entrada e Slots de Documentos

Os arquivos podem ingressar no fluxo por **upload manual**, **câmera/scanner** (Capacitor em dispositivos móveis) ou pela **fila do Google Drive** (`GET /api/drive/list?folderName=AppSheet_Propostas` → `processInboxFile`).

### Slots Padrão (`REQUIRED_DOCS`)
1. **Proposta R&J** (`proposta`) — Condições comerciais, imóvel, valores, entradas e séries de pagamento.
2. **Ficha Cadastral** (`ficha`) — Qualificação completa dos compradores, contatos, profissão, endereço e equipe de vendas.
3. **RG** (`rg`) — Documento de identidade (RG ou CNH).
4. **CPF** (`cpf`) — Comprovante ou número de inscrição no CPF.
5. **Comprovante de Residência** (`residencia`) — Contas de consumo ou correspondência para conferência de CEP e logradouro.
6. **Comprovante de Estado Civil** (`civil`) — Certidão de nascimento, casamento, averbação de divórcio ou óbito.
7. **Documentos Adicionais** (`additional-*`) — Slots dinâmicos criados sob demanda pelo usuário.

---

## 3. Validação e Pré-Processamento no Frontend (`extractDataFromFiles`)

Antes de acionar o servidor, a função `extractDataFromFiles` executa três camadas de preparação no navegador:

### 3.1. Validação de Integridade e Formato
- **Tamanho mínimo**: Qualquer arquivo com `file.size === 0` interrompe o processo imediatamente com erro informativo (`"O arquivo ... está vazio (0 bytes)..."`).
- **Extensões aceitas**: `pdf`, `png`, `jpg`, `jpeg`, `webp`, `gif`, `txt`, `docx`, `doc`. Qualquer outra extensão é rejeitada antes do envio para evitar chamadas desnecessárias à API de IA.

### 3.2. Tratamento por Tipo de Arquivo

1. **Arquivos Mescláveis (`PDF`, `JPG`, `JPEG`, `PNG`)**
   - São agrupados em `pdfDocsToMerge` e unificados em um único arquivo PDF via **`PDFDocument` (`pdf-lib`)**.
   - **PDFs existentes**: Todas as páginas são copiadas integralmente para o PDF master.
   - **Imagens JPG/PNG**: Passam pela rotina **`optimizeImageForOcr`**:
     - Redimensionamento proporcional limitando largura ou altura máxima a **`1600px`** (preserva nitidez de leitura de CPF/RG reduzindo drasticamente o consumo de banda e tokens).
     - Desenho em `<canvas>` com fundo sólido branco (`#FFFFFF`) para evitar artefatos de transparência de PNGs.
     - Exportação em **`image/jpeg` com qualidade `0.82`**, embutida como página do PDF master (com fallback para `embedPng` caso necessário).
   - Se o arquivo estiver corrompido ou protegido de forma ilegível pelo `pdf-lib`, a execução falha com mensagem clara indicando o arquivo específico.

2. **Documentos Microsoft Word (`.DOCX` / `.DOC`)**
   - Processados localmente pela biblioteca **`mammoth`** (`mammoth.extractRawText({ arrayBuffer })`).
   - O texto extraído é empacotado em um Blob `text/plain;charset=utf-8` e convertido para Base64 (`mimeType: "text/plain"`), permitindo leitura precisa das tabelas e parágrafos pela IA sem erros de MIME type.
   - Em caso de falha na leitura via `mammoth`, há fallback para envio binário direto.

3. **Outros Formatos Suportados (`.WEBP`, `.GIF`, `.TXT`)**
   - Convertidos individualmente via `FileReader.readAsDataURL` (`fileToBase64`) e anexados ao array `alternateParts` com seus respectivos `mimeType` (`image/webp`, `image/gif`, `text/plain`).

Ao final, o payload `parts[]` reúne:
- O PDF master unificado (quando existente) em `inlineData` (`application/pdf`);
- Todas as partes individuais (`alternateParts`);
- O bloco `text` contendo o prompt instrucional completo.

---

## 4. Prompt Instrucional e Contrato Estruturado (`EXTRACTION_SCHEMA`)

A requisição força a saída estritamente estruturada (`responseMimeType: "application/json"` + `responseSchema: EXTRACTION_SCHEMA`).

### 4.1. Regras Semânticas Aplicadas na Extração
- **Imóvel (`property`)**: Extrai `empreendimento` *(obrigatório)*, `unidade` *(obrigatório)*, `torre`, `cidade`, `estado` e `endereco`.
- **Equipe de Vendas (`salesTeam`)**: Identifica `corretor1`, `corretor2` e `gerente`.
- **Compradores (`customers[]`)**: Suporta múltiplos proponentes/cônjuges. Extrai `nome` *(obrigatório)*, `cpf` *(obrigatório)*, `telefone`, `email`, `dataNascimento`, `rgNumero`, `rgOrgao`, `rgDataExpedicao`, `estadoCivil`, `profissao`, `naturalidade`, `nacionalidade` e `address` individual (quando aplicável).
- **Endereço (`address`)**: `cep`, `logradouro`, `numero`, `complemento`, `bairro`, `cidade`, `estado`.
- **Fluxo de Pagamento (`payments[]`)**:
  - Campos: `quantidade` *(integer)*, `tipo` *(string)*, `valorUnitario` *(number)*, `vencimento` *(string)*, `valorTotal` *(number)*, além dos campos opcionais `deducao` e `tipoDeducao`.
  - **Preservação de periodicidade e classificação**: O prompt instrui explicitamente a manter qualificadores no campo `tipo` (ex.: `"INTERMEDIÁRIA ANUAL"`, `"REFORÇO SEMESTRAL"`, `"TRIMESTRAL"`, `"BÔNUS REPASSE"`, `"BÔNUS"`), essenciais para a expansão cronológica de datas e para a aplicação correta das regras de comissão/isenção no motor financeiro.
- **Totais Financeiros**:
  - `valorTotalProposta` *(obrigatório)*: Valor nominal total da venda indicado no documento.
  - `valorEntrada`: Valor total das parcelas classificadas como entrada (sinal, ato, princípio de pagamento).
- **Validações Automáticas (`validations`)**:
  - `cpfMatch`: Compara o CPF dos documentos de identificação com o CPF da ficha cadastral/proposta.
  - `totalValueMatch`: Confere se o somatório das séries de pagamento equivale ao `valorTotalProposta`.
  - `message`: Diagnóstico objetivo sobre eventuais divergências ou inconsistências encontradas.
- **Checklist Documental (`documents[]`)**: Lista os tipos de documentos reconhecidos (`type`, `found`, `description`), com descrições curtas (limite instrucional de até ~10 palavras para prevenir truncamento de tokens JSON).

---

## 5. Orquestração, Segurança e Failover no Servidor (`POST /api/gemini/extract`)

O frontend não possui acesso à chave de API; todas as chamadas passam pelo endpoint proxy autenticado pelo servidor Express (`/server.ts`), protegendo `process.env.GEMINI_API_KEY`.

### 5.1. Pool de Modelos e Resiliência
O sistema implementa dupla camada de tolerância a falhas (cliente + servidor):

- **Pool ordenado de modelos candidatos**:
  1. `gemini-3.8-flash`
  2. `gemini-2.5-flash`
  3. `gemini-3.1-flash-lite`
  4. `gemini-flash-latest`

- **Gestão de Cota (`quotaExhaustedModels`)**:
  - Se um modelo retornar erro de cota (`429` / `RESOURCE_EXHAUSTED`), ele é colocado em **cooldown de 45 minutos** e ignorado automaticamente pelas requisições seguintes até expirar.

- **Timeouts Dinâmicos e Limite Global**:
  - O servidor mede o tamanho total do payload em Base64:
    - **Payload padrão ($\le$ 1,5 MB)**: timeout por modelo de **35 segundos**.
    - **Payload pesado ($>$ 1,5 MB, ex.: PDFs multipáginas)**: timeout ampliado para **70 segundos**.
  - **Teto global da cascata**: `160 segundos` (`MAX_TOTAL_DURATION_MS`) para evitar travamento do gateway HTTP.

- **Otimização de Latência (`thinkingConfig`)**:
  - Modelos da família `gemini-3*` utilizam `thinkingLevel` reduzido (`LOW`, ou `MINIMAL` em variantes `lite`).
  - Modelos `gemini-2.5*` não-lite utilizam `thinkingBudget: 0` para priorizar velocidade e determinismo na extração JSON.

- **Interrupção Imediata vs. Failover**:
  - **Erros permanentes** (PDF sem páginas válidas, MIME type não suportado, chave inválida): interrompem a cascata imediatamente e retornam status `400`/`401` explicativo ao usuário.
  - **Erros transitórios** (`500`, `502`, `503`, `504`, `429`, `DEADLINE_EXCEEDED`, timeouts ou HTML de reinício de contêiner): acionam failover automático para o próximo modelo com breves intervalos de espera (`300ms` a `1800ms`) e tentativa final de recuperação em `gemini-2.5-flash`.

---

## 6. Reparo de JSON e Fluxo Pós-Extração

### 6.1. Sanitização e Parsing Resiliente
Ao receber `responseData.text` no frontend:
1. Tenta o parsing padrão com `JSON.parse(text)`.
2. Caso ocorra erro de sintaxe (por exemplo, corte ou aspas não escapadas em resposta extensa), o sistema aciona automaticamente **`jsonrepair(text)`** antes de refazer o `JSON.parse`.
3. Se mesmo após o reparo o JSON permanecer inválido, exibe erro controlado e marca os arquivos com status `'error'`.

### 6.2. Integração Automática com o Restante do Sistema
Assim que `setResult(parsed)` é executado com sucesso:
- Todos os slots em `docs` são marcados com `status: 'completed'`.
- Os efeitos reativos (`useEffect`) do aplicativo assumem automaticamente o resultado extraído para:
  - Aplicar as regras de comissão e dedução do **Empreendimento** correspondente (`empreendimentos`);
  - Carregar o modelo de **Rateio de Cargos** vinculado ou padrão;
  - Executar o cálculo financeiro líquido (`processarProposta` e `runSimulation`), gerando o fluxo de parcelas expandido e as condições de pagamento;
  - Habilitar imediatamente as exportações (Ficha + Docs PDF, CSV, JSON Comercial, Planilha Webropay, Contrato de Corretagem em PDF/DOCX/HTML e envio para Secvendas ReJ / Google Drive / Sheets / Firestore).

---

## 7. Mapeamento de Erros Tratados

| Código HTTP / Origem | Cenário Detectado | Mensagem Exibida ao Usuário |
| :--- | :--- | :--- |
| Cliente (`size === 0`) | Arquivo vazio | *"O arquivo ... está vazio (0 bytes) e não pode ser processado."* |
| Cliente (extensão inválida) | Formato não aceito | *"O formato do arquivo ... não é suportado pelo analisador de IA."* |
| Cliente (`pdf-lib`) | PDF corrompido ou protegido | *"O arquivo ... parece estar corrompido ou é inválido."* |
| `400` (`server.ts`) | PDF sem páginas / em branco | *"O arquivo PDF enviado parece não conter nenhuma página válida ou está em branco."* |
| `400` (`server.ts`) | MIME inválido na API | *"O formato de arquivo enviado não é suportado pelo analisador de documentos."* |
| `401` (`server.ts`) | Chave Gemini ausente/inválida | *"A chave de API do Gemini configurada é inválida ou expirou."* |
| `429` (`server.ts`) | Limite de requisições atingido | *"Limite de requisições do Gemini excedido temporariamente."* |
| `503` (`server.ts`) | Sobrecarga temporária da IA | *"Os servidores de inteligência artificial da Google estão temporariamente com alta demanda."* |
| `504` (`server.ts`) | Timeout excedido | *"O tempo de processamento do documento excedeu o limite. Tente enviar arquivos menores..."* |
