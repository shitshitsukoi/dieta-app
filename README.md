# Dieta — app pessoal (PWA)

App para ver e ajustar a dieta, calcular macros de qualquer alimento (TACO + rótulos próprios) e registrar o que sair do plano.
Funciona no PC e no celular (instalável) e guarda os dados numa planilha Google.

- **Frontend:** `index.html`, `app.js`, `style.css`, `sw.js` (offline). Publicado pelo GitHub Pages.
- **Base de alimentos:** `data/taco.json`, TACO 4ª ed. (NEPA/UNICAMP, 2011), convertida de [marcelosanto/tabela_taco](https://github.com/marcelosanto/tabela_taco) (MIT). Valores por 100 g.
- **Backend:** `apps-script/Code.gs`, colado na planilha (Extensões > Apps Script). Instruções no topo do arquivo.
- **Dados pessoais:** ficam só na planilha Google (não neste repositório).

## Backup
1. Código: este repositório (histórico do git).
2. Dados: planilha Google (histórico de versões) + aba oculta `_versoes` (últimos 30 salvamentos) + cópia semanal automática na pasta "Dieta App - Backups" do Drive (últimas 12).
3. Manual: no app, Mais > Baixar backup (.json) / Restaurar backup.
