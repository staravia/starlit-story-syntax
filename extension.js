const vscode = require('vscode');

function activate(context) {
    const diagnostics = vscode.languages.createDiagnosticCollection('starlit');
    context.subscriptions.push(diagnostics);

    const knotHeaderRe = /^==\s*([\w-]+)\s*==\s*$/;
    const genericDivertRe = /^(\s*->\s*)([\w-]+)\s*$/;
    const controlTargets = new Set(['PAUSE', 'END', 'START', 'EMPTY']);

    const multiBranchOpenRe = /^\{$/;
    const inlineConditionStrictRe = /^\{\s*[\w-]+\s*(?:==|!=|<=|>=|<|>)\s*(?:"[^"]*"|[\w-]+)\s*:\s*$/;
    const interpolationOnlyRe = /^\{[^{}:]*\}$/;
    const closeBraceRe = /^\}$/;
    const branchLineRe = /^(-)\s*(?:else|([\w-]+)\s*(?:==|!=|<=|>=|<|>)\s*(?:"[^"]*"|[\w-]+))\s*:/;
    const varDeclarationRe = /^VAR\s+([\w-]+)\s*=/;

    const knownTagKeys = new Set([
        'event', 'lookat', 'moveto', 'state', 'anim', 'face',
        'agent_disable', 'agent_enable', 'align', 'style', 'speaker',
        'camera', 'duration', 'delay', 'bgm', 'sfx', 'clear'
    ]);
    const paramGroupRe = /^(\([\w.-]+\)\s*)+$/;

    function validateTag(text, rawText, lineIndex, indent, errors) {
        const content = text.slice(1).trim();
        if (content.length === 0) {
            errors.push(new vscode.Diagnostic(
                new vscode.Range(lineIndex, indent, lineIndex, indent + 1),
                `Empty tag - expected '#' followed by a tag name.`,
                vscode.DiagnosticSeverity.Error
            ));
            return;
        }

        const parenIndex = content.indexOf('(');
        const namePart = (parenIndex === -1 ? content : content.slice(0, parenIndex)).trim();
        const paramsPart = parenIndex === -1 ? '' : content.slice(parenIndex).trim();

        const nameStart = rawText.indexOf(namePart, indent);
        const spaceOffset = namePart.search(/\s/);

        if (spaceOffset !== -1) {
            errors.push(new vscode.Diagnostic(
                new vscode.Range(lineIndex, nameStart + spaceOffset, lineIndex, nameStart + namePart.length),
                `Unexpected space in tag name. Wrap extra values in parentheses, e.g. '(param)'.`,
                vscode.DiagnosticSeverity.Error
            ));
        } else {
            const isKnown = [...knownTagKeys].some(key => namePart === key || namePart.startsWith(key + '_'));
            if (!isKnown) {
                errors.push(new vscode.Diagnostic(
                    new vscode.Range(lineIndex, nameStart, lineIndex, nameStart + namePart.length),
                    `Unknown tag '${namePart}'. Expected one of: ${[...knownTagKeys].join(', ')}.`,
                    vscode.DiagnosticSeverity.Error
                ));
            }
        }

        if (paramsPart.length > 0 && !paramGroupRe.test(paramsPart)) {
            const paramsStart = rawText.indexOf(paramsPart, nameStart + namePart.length);
            errors.push(new vscode.Diagnostic(
                new vscode.Range(lineIndex, paramsStart, lineIndex, rawText.length),
                `Invalid parameter syntax - expected '(param1) (param2)'.`,
                vscode.DiagnosticSeverity.Error
            ));
        }
    }

    function diagnoseCondition(text) {
        const quoteCount = (text.match(/"/g) || []).length;
        if (quoteCount % 2 !== 0)
            return "Unterminated string literal (missing closing quote).";

        if (!text.endsWith(':'))
            return "Condition is missing a trailing ':' to close it.";

        const inner = text.slice(1, -1).trim();
        const hasOperator = /(==|!=|<=|>=|<|>)/.test(inner);
        if (!hasOperator)
            return "Condition is missing a comparison operator (==, !=, <, <=, >, >=).";

        return "Malformed conditional expression - expected '{ variable OP value:'.";
    }

    function validate(doc) {
        if (doc.languageId !== 'starlit') return;

        const knotHeaders = []; // { name, line, col }
        const diverts = [];     // { line, col, target }
        const knownVars = new Set();
        const blockStack = [];  // { line, col, kind: 'multi' | 'inline' }
        const errors = [];
        const warnings = [];

        let inBlockComment = false;

        for (let i = 0; i < doc.lineCount; i++) {
            const rawText = doc.lineAt(i).text;
            let workingText = rawText;

            if (inBlockComment) {
                const endIdx = workingText.indexOf('*/');
                if (endIdx === -1) continue;
                workingText = workingText.slice(endIdx + 2);
                inBlockComment = false;
            }

            while (true) {
                const startIdx = workingText.indexOf('/*');
                if (startIdx === -1) break;
                const endIdx = workingText.indexOf('*/', startIdx + 2);
                if (endIdx === -1) {
                    workingText = workingText.slice(0, startIdx);
                    inBlockComment = true;
                    break;
                }
                workingText = workingText.slice(0, startIdx) + workingText.slice(endIdx + 2);
            }

            const lineCommentIdx = workingText.indexOf('//');
            if (lineCommentIdx !== -1) {
                workingText = workingText.slice(0, lineCommentIdx);
            }

            const text = workingText.trim();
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

            if (interpolationOnlyRe.test(text)) {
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

            if (text.startsWith('{')) {
                if (inlineConditionStrictRe.test(text)) {
                    blockStack.push({ line: i, col: indent, kind: 'inline' });
                } else {
                    errors.push(new vscode.Diagnostic(
                        new vscode.Range(i, indent, i, rawText.length),
                        diagnoseCondition(text),
                        vscode.DiagnosticSeverity.Error
                    ));
                }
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

            if (text.startsWith('#')) {
                validateTag(text, rawText, i, indent, errors);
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
