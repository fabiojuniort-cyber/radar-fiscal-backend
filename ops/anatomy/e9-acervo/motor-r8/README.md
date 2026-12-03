# E9 R8 — Anatomia do Ato

Base de integração `f798c3b9` (R7 aprovado). Base local da prova `0e1962e9`,
com os mesmos insumos e código de Anatomia do R7. Capturas `defe90d`,
conferidas por tamanho e SHA-256 no manifesto original. A matriz candidata
tem 30 células aceitas, 33 cobertas e 28 pendentes de cobertura, de 61.

| Captura | Caracteres da região | Célula | Resultado |
| --- | ---: | --- | --- |
| Convênio ICMS 100/97 | 30.364 | CONFAZ · Convênio ICMS · médio | Aceite candidato |
| Ajuste SINIEF 2/09 | 41.489 | CONFAZ · Ajuste SINIEF · médio | Aceite candidato |
| Protocolo ICMS 14/06 | 13.798 | CONFAZ · Protocolo ICMS · médio | Aceite candidato |
| Protocolo ICMS 41/08 | 62.470 | CONFAZ · Protocolo ICMS · grande | Aceite candidato |
| RICMS Anexo I, art. 14 | 23.741 | SEFAZ-SP · RICMS artigo · médio | Leitura parcial por limite de proveniência local. Médio já aceito por outras amostras. Grande segue pendente. |

CONFAZ usa o texto visível normalizado da região `#content-core #parent-fieldname-text`.
SEFAZ-SP usa o texto canônico da região preparada, conforme a matriz.
O despacho CONFAZ e o decreto Planalto do lote são complementares e ficam fora
das células DOU. O ledger conserva os 157 registros anteriores e acrescenta
31 revalidações e quatro aceites candidatos, sujeitos à REV.

## Regras do leitor

- CONFAZ: o caminho normal usa a epígrafe esperada inclusa no início do texto
  visível ou a comparação literal de tipo, número e ano em
  `TIPO [Nº] NÚMERO, DE DIA DE MÊS DE 20AA`. O fallback legado exige
  `AJUSTE SINIEF N/AA` ou `PROTOCOLO ICMS N/AA` na identidade e
  `TIPO N[/AA], DE DIA[º|°] DE MÊS DE 20AA` no primeiro bloco visível,
  um `p.TituloAcordo`. Zeros iniciais são tolerados. Tipo, número e ano
  precisam coincidir, inclusive o ano após a barra, quando presente.
  Outro marcador `TituloAcordo` ou `A1-1TituloAcordo` na região invalida
  o fallback. Um parágrafo autônomo composto só por espaços é estrutural.
  Os negativos de R8 exercitam divergência de número e troca de tipo.
- Planalto M12: normalizar espaços apenas na comparação do marcador autônomo.
  A quebra entre “Redação dada” e “pela Lei” deixa de impedir o reconhecimento.
  A regra independe de `Artart` e protege também `part-59`, `part-64`,
  `part-95` e `part-99`. O conteúdo canônico e os offsets são preservados.
  A mesma regra também protege o marcador autônomo do § 4º em `http:M2`
  (`part-392`), com quebra de linha equivalente na nota editorial.

## Prova offline

Em dois checkouts, com dependências instaladas, criar as pastas de saída e rodar
sequencialmente, pois os probes usam arquivos temporários nos checkouts:

```sh
node --import tsx ops/anatomy/e9-acervo/motor-r7/equivalence.mts <base-r7> . <saida-a> --r8
node --import tsx ops/anatomy/e9-acervo/motor-r7/equivalence.mts <base-r7> . <saida-b> --r8
```

Comparar o SHA-256 de `proof.json` nas duas saídas.

## Captura oficial fora da prova offline

`node ops/anatomy/capture-normas-leg-r8.mjs <diretório-novo>` consulta os
URNs das Leis 14.859/2024 e 14.789/2023 via GET, guarda o JSON e resolve o
binário HTML da versão atualizada. O manifesto guarda URN, versão, URL efetiva,
HTTP, recebimento, tamanho e hash. As tentativas locais retornaram falha DNS.
A Portaria MF 1.634/2023 continua pendente. A Biblioteca Digital lista o PDF do
DOU no registro 530933, mas a tentativa de acesso não retornou o arquivo.
