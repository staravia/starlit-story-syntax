const vscode = require('vscode');

function activate(context) {
    const diagnostics = vscode.languages.createDiagnosticCollection('starlit');
    context.subscriptions.push(diagnostics);

    const knotHeaderRe = /^==\s*([\w-]+)\s*==\s*$/;
    const genericDivertRe = /^(\s*->\s*)([\w-]+)\s*$/;
    const controlTargets = new Set(['PAUSE', 'END', 'START', 'EMPTY']);

    const multiBranchOpenRe = /^\{$/;
    const inlineConditionOpenRe = /^\{.*:.*$/;
    const closeBraceRe = /^\}$/;
    const branchLineRe = /^(-)\s*(?:else|([\w-]+)\s*(?:==|!=|<=|>=|<|>)\s*(?:"[^"]*"|[\w-]+))\s*:/;
    const varDeclarationRe = /^VAR\s+([\w-]+)\s*=/;

    function validate(doc) {
        if (doc.languageId !== 'starlit') return;

        const knotHeaders = []; // { name, line, col }
        const diverts = [];     // { line, col, target }
        const knownVars = new Set();
        const blockStack = [];  // { line, col, kind: 'multi' | 'inline' }
        const errors = [];
        const warnings = [];

        for (let i = 0; i < doc.lineCount; i++) {
            const rawText = doc.lineAt(i).text;
            const text = rawText.trim();
            const indent = rawText.length - rawText.trimStart().length;

            if (text.length === 0) continue;

            const varMatch = text.match(varDeclarationRe);
            if (varMatch) {
                knownVars.add(varMatch[1]);
                continue;
            }

            const knotMatch = rawText.match(knotHeaderRe);
            if (knotMatch) {
                knotHeaders.push({
                    name: knotMatch[1],
                    line: i,
                    col: rawText.indexOf(knotMatch[1])
                });
                continue;
            }

            if (closeBraceRe.test(text)) {
                if (blockStack.length === 0) {
                    errors.push(new vscode.Diagnostic(
                        new vscode.Range(i, indent, i, indent + 1),
                        `Unexpected '}' with no matching '{'.`,
                        vscode.DiagnosticSeverity.Error
                    ));
                } else {
                    blockStack.pop();
                }
                continue;
            }

            if (multiBranchOpenRe.test(text)) {
                blockStack.push({ line: i, col: indent, kind: 'multi' });
                continue;
            }

            if (inlineConditionOpenRe.test(text) && !text.endsWith('}')) {
                blockStack.push({ line: i, col: indent, kind: 'inline' });
                continue;
            }

            const branchMatch = text.match(branchLineRe);
            if (branchMatch) {
                const top = blockStack[blockStack.length - 1];
                if (!top || top.kind !== 'multi') {
                    errors.push(new vscode.Diagnostic(
                        new vscode.Range(i, indent, i, rawText.length),
                        `'-' branch line found outside a '{ }' block.`,
                        vscode.DiagnosticSeverity.Error
                    ));
                }

                const varName = branchMatch[2];
                if (varName && !knownVars.has(varName)) {
                    const varCol = rawText.indexOf(varName, indent);
                    warnings.push(new vscode.Diagnostic(
                        new vscode.Range(i, varCol, i, varCol + varName.length),
                        `Variable '${varName}' is not declared with VAR.`,
                        vscode.DiagnosticSeverity.Warning
                    ));
                }
                continue;
            }

            const divertMatch = rawText.match(genericDivertRe);
            if (divertMatch && !controlTargets.has(divertMatch[2])) {
                diverts.push({
                    line: i,
                    col: divertMatch[1].length,
                    target: divertMatch[2]
                });
            }
        }

        for (const unclosed of blockStack) {
            errors.push(new vscode.Diagnostic(
                new vscode.Range(unclosed.line, unclosed.col, unclosed.line, unclosed.col + 1),
                `'{' is never closed with a matching '}'.`,
                vscode.DiagnosticSeverity.Error
            ));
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

        diagnostics.set(doc.uri, [
            ...errors,
            ...missingKnotErrors,
            ...unusedKnotWarnings,
            ...warnings
        ]);
    }

    vscode.workspace.onDidOpenTextDocument(validate, null, context.subscriptions);
    vscode.workspace.onDidChangeTextDocument(e => validate(e.document), null, context.subscriptions);
    vscode.workspace.textDocuments.forEach(validate);
}

module.exports = { activate };
