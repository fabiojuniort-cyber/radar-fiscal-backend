# Guia 1 — Gravar as regras dos 615 Novos tipos (Windows, PowerShell)

**O que esta rotina faz:** grava, no Filtro de Coleta, a regra de cada um dos 615 tipos da planilha `novos-tipos-2026-11.csv`:
- 19 com o modo **Manter sempre**;
- 51 com o modo **Manter só se tiver termo tributário**;
- 545 com o modo **Excluir, salvo termo forte**.

As mudanças em relação à planilha recebida estão em `novos-tipos-2026-11-ajustes.md`.

**O que ela NÃO faz:** **não apaga nenhuma publicação.** Ela só usa a função de *salvar regra* (`/save`), que vale para as **coletas futuras**. Para limpar o acervo já guardado, use o **Guia 2** (`NOVOS-TIPOS-LIMPEZA-PELA-TELA.md`), que é uma decisão à parte e feita pela tela.

> ⚠️ **Nunca cole senha, token ou cookie no chat, em issue ou em PR.** A senha é digitada sem aparecer na tela e não fica gravada em arquivo.

## 1. Instalação (uma vez só)

1. Instale o **Git for Windows**: <https://git-scm.com/download/win>. Aceite as opções padrão.
2. Instale o **Node.js 24**: <https://nodejs.org/>. Escolha a versão **24.x** e aceite as opções padrão.
3. Abra o **PowerShell**: menu Iniciar → digite "PowerShell" → Enter.
4. Confira as versões:
   ```powershell
   git --version
   node --version
   ```
   O `node --version` deve mostrar `v24.` alguma coisa.
5. Baixe o projeto e instale as dependências:
   ```powershell
   cd $HOME
   git clone https://github.com/fabiojuniort-cyber/radar-fiscal-backend.git
   cd radar-fiscal-backend
   git checkout claude/f3-new-types-batch
   npm ci
   ```
   O `npm ci` leva alguns minutos.

## 2. Preparar a janela

Repita isto **toda vez** que abrir um PowerShell novo para rodar a rotina:

```powershell
cd $HOME\radar-fiscal-backend
$BASE = "https://radar-fiscal-backend-production.up.railway.app"
$CSV  = "ops/collection-filter/novos-tipos-2026-11.csv"
$OUT  = "$HOME\saida-novos-tipos"
$env:ADMIN_EMAIL = "seu-email-de-administrador@exemplo.com"
$senha = Read-Host "Senha do administrador" -AsSecureString
$env:ADMIN_PASSWORD = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($senha))
```

- **URL do backend:** é o endereço público do backend do TriFaros (acima). Se ele mudar, pegue o novo no painel do Railway: serviço **radar-fiscal-backend** → **Settings** → **Networking** → domínio público.
- A senha é digitada **sem aparecer na tela** e fica só nesta janela do PowerShell.

## 3. Conferir antes, sem gravar nada (`--dry-run`)

```powershell
npx tsx ops/collection-filter/apply-new-types.ts plan   --base-url $BASE --csv $CSV --out $OUT
npx tsx ops/collection-filter/apply-new-types.ts phase1 --base-url $BASE --csv $CSV --out $OUT --dry-run
```

**`plan`** compara a planilha com a lista atual de Novos tipos e grava o resultado em `$OUT\divergences.md`. Abra esse arquivo:
```powershell
notepad "$OUT\divergences.md"
```
- **CSV_WITHOUT_LIVE_ITEM:** o tipo da planilha não está mais na lista de Novos tipos. Por exemplo, já foi classificado ou o nome mudou.
- **LIVE_NOT_IN_CSV:** um tipo novo apareceu depois da planilha.
- **COUNT_DIFFERENCE:** é só informativa, porque o acervo muda todo dia.

Se o `plan` terminar com erro por causa de divergências e você estiver de acordo com elas, acrescente `--allow-divergences` aos comandos seguintes. As linhas divergentes são ignoradas.

**`phase1 --dry-run`** só consulta, **não grava nada**. Exemplo de saída (os nomes e números aqui são ilustrativos):
```
inventário READY: 615 tipos abertos
[dry-run] doe-sp/Aviso KEEP_IF_TAX_TERM preview count=0 (informativo; nada é apagado) 812ms
[dry-run] dou/Extratos de Contratos EXCLUDE_UNLESS_STRONG preview count=44 (informativo; nada é apagado) 1530ms
...
phase1 resumo: salvos=0 ja_salvos=0 nomes_invalidos=0 sem_item_vivo=0 erro=nao dry_run=true
nenhuma publicação foi apagada (rotina só usa /save)
```
O `count` mostra quantas publicações **já guardadas** aquele modo descartaria numa **limpeza futura**. **Esta rotina não apaga essas publicações.**

## 4. Gravar as regras (comando real)

```powershell
npx tsx ops/collection-filter/apply-new-types.ts phase1 --base-url $BASE --csv $CSV --out $OUT
```

Exemplo de saída (os nomes e números aqui são ilustrativos):
```
inventário READY: 615 tipos abertos
[saved] doe-sp/Aviso KEEP_IF_TAX_TERM rev=1201 preview=0 840ms
[saved] dou/Extratos de Contratos EXCLUDE_UNLESS_STRONG rev=1202 preview=44 1611ms
...
phase1 resumo: salvos=615 ja_salvos=0 nomes_invalidos=0 sem_item_vivo=0 erro=nao dry_run=false
nenhuma publicação foi apagada (rotina só usa /save)
```

- São 615 tipos, um de cada vez. Pode levar de **minutos a cerca de uma hora**.
- Se cair a conexão ou você fechar a janela, **rode o mesmo comando de novo, com o mesmo `$OUT`**. Os tipos já salvos são pulados (`[skip] ... já salvo`).
- Não apague a pasta `$OUT` enquanto não terminar.
- Se o servidor recusar o **nome** de um tipo por não ser um nome de ato (`invalid_direct_rule_name`, por exemplo "96/2026"), a rotina **pula** o tipo, mostra `[pulado] ...` e **continua**. O resumo traz `nomes_invalidos=N`, e a lista fica em `$OUT\phase1-invalid-names.csv`. Mande essa lista para a COORD. Nada é gravado para esses tipos.
- Se aparecer erro (`erro=sim`), a rotina para no primeiro tipo com problema. Copie as últimas linhas, **sem a senha**, para a COORD.
- O relatório por tipo fica em `$OUT\phase1-report.csv`, que abre no Excel.

## 5. Conferir na tela que as regras entraram

1. Entre no site do TriFaros com a sua conta de administrador e abra **Administração → Filtro de Coleta** (`/admin/filtro-coleta`).
2. No topo, **"Política publicada: vX · revisão N"**: cada tipo salvo aumenta a revisão em 1. O aumento deve ser igual ao número `salvos=` do resumo da rotina (somando as execuções), mais qualquer outra alteração feita no Filtro de Coleta no mesmo período. Se a rotina salvou menos de 615 porque alguns tipos já não estavam na fila, a revisão sobe menos.
3. A aba **"Novos tipos (N)"** deve mostrar bem menos itens. Os tipos gravados saem da fila.
4. Na aba **Tipos**, filtre a coluna **Nome do ato** por alguns tipos da planilha (por exemplo "Extratos de Contratos", "Comunicado", "Renovação de Inscrição Estadual") e confira a coluna **Modo**:
   - "Excluir, salvo termo forte";
   - "Manter só se tiver termo tributário";
   - "Manter sempre".
5. A aba **Desconsiderados** passa a registrar, nas próximas coletas, o que for descartado por essas regras.

## 6. Ao terminar

Feche o PowerShell. A senha some junto. Se quiser limpar antes:
```powershell
Remove-Item Env:ADMIN_PASSWORD
```

## 7. Rodar de novo depois da correção do DOE-SP (28/11/2026)

**O que aconteceu na primeira execução:** o resumo foi `salvos=47` (todos do DOU) e `sem_item_vivo=569` (quase todo o DOE-SP). Nenhuma publicação foi apagada.

**A causa:** o acervo grava a seção do DOE-SP como `Atos Normativos`, e a planilha traz `ATOS NORMATIVOS`. A rotina comparava a seção diferenciando maiúsculas e minúsculas, então nenhum tipo do DOE-SP casou com a fila. Para o servidor as duas formas são a mesma seção, porque as regras são gravadas em maiúsculas. A correção faz a rotina comparar a seção sem diferenciar maiúsculas e minúsculas.

**Para rodar de novo,** no mesmo computador e com a **mesma pasta `$OUT`** da primeira vez:

```powershell
cd $HOME\radar-fiscal-backend
git fetch origin
git checkout main
git pull
npm ci
```

Prepare a janela como na seção 2 (variáveis `$BASE`, `$CSV`, `$OUT`, e-mail e senha). Depois:

```powershell
npx tsx ops/collection-filter/apply-new-types.ts plan   --base-url $BASE --csv $CSV --out $OUT
npx tsx ops/collection-filter/apply-new-types.ts phase1 --base-url $BASE --csv $CSV --out $OUT --dry-run --allow-divergences
npx tsx ops/collection-filter/apply-new-types.ts phase1 --base-url $BASE --csv $CSV --out $OUT --allow-divergences
```

**O que esperar:**
- **No `plan`:** as linhas do DOE-SP passam a aparecer como **combinadas**.
- **Os 47 tipos do DOU já gravados** aparecem como `sem item vivo`. Isso é esperado: depois de gravados, eles saíram da fila de Novos tipos. Por isso os comandos usam `--allow-divergences`.
- **Na `phase1`:** os 47 aparecem como `[skip] ... já salvo` e não são gravados de novo. Os tipos do DOE-SP que ainda estão na fila aparecem como `[saved]`.
- **No fim:** de novo `nenhuma publicação foi apagada (rotina só usa /save)`.
- **Tipos que continuarem como "sem item vivo"** não estão mais na fila aberta, ou porque já foram classificados ou porque o nome mudou. Eles estão listados em `$OUT\divergences.md`. A rotina não grava nada para eles.

## 8. Nomes inválidos e a linha "658/2026" (02/12/2026)

A segunda execução terminou com `ja_salvos=397`, `sem_item_vivo=218` e `erro=nao`, e a fila de Novos tipos caiu para 92. Nenhuma publicação foi apagada.

- **"658/2026" saiu da planilha.** É um resto de extração, só um número, e o servidor não aceita regra com esse nome. A planilha passou de 616 para 615 linhas: 19 / 51 / 545.
- **Nomes assim agora são pulados.** Se a fila trouxer outro nome que o servidor recusa (por exemplo "96/2026"), a rotina não para mais: ela pula o tipo e o anota em `$OUT\phase1-invalid-names.csv` (veja a seção 4).
- **Os 92 tipos que restam na fila** serão classificados pela COORD numa planilha complementar. Ela será rodada com estes mesmos comandos, apontando `$CSV` para a planilha nova e usando **uma pasta `$OUT` nova**.

## Observações técnicas

- A rotina só chama `GET /new-types`, `POST /direct-rule/preview` e `POST /direct-rule/save`, um tipo por vez, sempre com uma prévia nova antes de salvar.
- O `/save` grava apenas a regra e nunca expurga o acervo: `saveDirectFilterRule` devolve `deletedCount: 0`, e a rota não chama `collection_filter_direct_purge_batch`.
- A rotina não toca a taxonomia e não usa "Reaplicar filtro ao acervo".
