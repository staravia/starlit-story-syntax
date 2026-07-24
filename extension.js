const vscode = require('vscode');

function activate(context) {
    const diagnostics = vscode.languages.createDiagnosticCollection('starlit');
    context.subscriptions.push(diagnostics);

    const knotHeaderRe = /^==\s*([\w-]+)\s*==\s*$/;
    const genericDivertRe = /^(\s*->\s*)([\w-]+)\s*$/;
    const controlTargets = new Set(['PAUSE', 'END', 'START', 'EMPTY']);

    function validate(doc) {
        if (doc.languageId !== 'starlit') return;

        const knotHeaders = []; // { name, line, col }
        const diverts = [];     // { line, col, target }

        for (let i = 0; i < doc.lineCount; i++) {
            const text = doc.lineAt(i).text;

            const knotMatch = text.match(knotHeaderRe);
            if (knotMatch) {
                knotHeaders.push({
                    name: knotMatch[1],
                    line: i,
                    col: text.indexOf(knotMatch[1])
                });
            }

            const divertMatch = text.match(genericDivertRe);
            if (divertMatch && !controlTargets.has(divertMatch[2])) {
                diverts.push({
                    line: i,
                    col: divertMatch[1].length,
                    target: divertMatch[2]
                });
            }
        }

        const knotNames = new Set(knotHeaders.map(k => k.name));
        const usedTargets = new Set(diverts.map(d => d.target));

        const missingKnotErrors = diverts
            .filter(d => !knotNames.has(d.target))
            .map(d => {
                const range = new vscode.Range(
                    d.line, d.col,
                    d.line, d.col + d.target.length
                );
                return new vscode.Diagnostic(
                    range,
                    `Knot '${d.target}' does not exist.`,
                    vscode.DiagnosticSeverity.Error
                );
            });

        const unusedKnotWarnings = knotHeaders
            .filter(k => !usedTargets.has(k.name))
            .map(k => {
                const range = new vscode.Range(
                    k.line, k.col,
                    k.line, k.col + k.name.length
                );
                return new vscode.Diagnostic(
                    range,
                    `Knot '${k.name}' is never diverted to.`,
                    vscode.DiagnosticSeverity.Warning
                );
            });

        diagnostics.set(doc.uri, [...missingKnotErrors, ...unusedKnotWarnings]);
    }

    vscode.workspace.onDidOpenTextDocument(validate, null, context.subscriptions);
    vscode.workspace.onDidChangeTextDocument(e => validate(e.document), null, context.subscriptions);
    vscode.workspace.textDocuments.forEach(validate);
}

module.exports = { activate };