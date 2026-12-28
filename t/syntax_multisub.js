// Tokenizes Perl through the real TextMate engine used by VS Code
// (vscode-textmate + vscode-oniguruma) with the extension's grammars and
// injections, and checks that `multi` inside Syntax::Keyword::MultiSub gets
// storage.type.sub.multi while the same text outside that module does not.
//
// Run from the repository root: node t/syntax_multisub.js

const fs = require('fs');
const path = require('path');
const assert = require('assert');

const root = path.resolve(__dirname, '..');
const serverModules = path.join(root, 'server', 'node_modules');
const vsctm = require(path.join(serverModules, 'vscode-textmate'));
const oniguruma = require(path.join(serverModules, 'vscode-oniguruma'));

const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const grammarEntries = pkg.contributes.grammars;

const grammarByScope = {};
for (const entry of grammarEntries) {
    grammarByScope[entry.scopeName] = entry;
}

// Injection grammars registered with injectTo: source.perl
function injectionsFor(scopeName) {
    return grammarEntries
        .filter(e => e.injectTo && e.injectTo.includes(scopeName))
        .map(e => e.scopeName);
}

function loadGrammarFile(scopeName) {
    const entry = grammarByScope[scopeName];
    if (!entry) {
        throw new Error(`No grammar registered for ${scopeName} in package.json`);
    }
    const file = path.join(root, entry.path);
    if (!fs.existsSync(file)) {
        throw new Error(`Grammar file missing: ${entry.path}`);
    }
    return JSON.parse(fs.readFileSync(file, 'utf8'));
}

async function createRegistry() {
    const wasmBin = fs.readFileSync(path.join(serverModules, 'vscode-oniguruma', 'release', 'onig.wasm'));
    const vscodeOnigurumaLib = oniguruma.loadWASM(wasmBin.buffer).then(() => ({
        createOnigScanner: patterns => new oniguruma.OnigScanner(patterns),
        createOnigString: str => new oniguruma.OnigString(str),
    }));

    return new vsctm.Registry({
        onigLib: vscodeOnigurumaLib,
        loadGrammar: async scopeName => {
            if (!grammarByScope[scopeName]) {
                return null;
            }
            const raw = loadGrammarFile(scopeName);
            return vsctm.parseRawGrammar(JSON.stringify(raw), `${scopeName}.json`);
        },
        getInjections: scopeName => injectionsFor(scopeName),
    });
}

// Returns the list of tokens for each line as {text, scopes}.
function tokenize(grammar, code) {
    let ruleStack = vsctm.INITIAL;
    const out = [];
    for (const line of code.split('\n')) {
        const result = grammar.tokenizeLine(line, ruleStack);
        for (const tok of result.tokens) {
            out.push({
                text: line.substring(tok.startIndex, tok.endIndex),
                scopes: tok.scopes,
            });
        }
        ruleStack = result.ruleStack;
    }
    return out;
}

function scopesOfWord(tokens, word) {
    const tok = tokens.find(t => t.text === word);
    assert.ok(tok, `token "${word}" not found in tokenized output`);
    return tok.scopes;
}

(async () => {
    const registry = await createRegistry();
    const grammar = await registry.loadGrammar('source.perl');
    assert.ok(grammar, 'source.perl grammar failed to load');

    const withModule = [
        'use Syntax::Keyword::MultiSub;',
        'use experimental \'signatures\';',
        '',
        'multi sub max()          { return undef; }',
        'multi sub max($x)        { return $x; }',
        'multi sub max($x, @more) { my $y = max(@more);',
        '                           return $x > $y ? $x : $y; }',
        '',
        'say max(1, 2, 15, 3, 4);',
    ].join('\n');

    const tokens = tokenize(grammar, withModule);

    // The module scope must be active on the multi line.
    const multiScopes = scopesOfWord(tokens, 'multi');
    assert.ok(
        multiScopes.includes('meta.multisub.perl'),
        `expected meta.multisub.perl scope on "multi", got: ${multiScopes.join(' ')}`
    );

    // Each `multi` keyword gets the storage type scope.
    const multiTokens = tokens.filter(t => t.text === 'multi');
    assert.strictEqual(multiTokens.length, 3, `expected 3 "multi" tokens, got ${multiTokens.length}`);
    for (const tok of multiTokens) {
        assert.ok(
            tok.scopes.includes('storage.type.sub.multi'),
            `expected storage.type.sub.multi on "multi", got: ${tok.scopes.join(' ')}`
        );
    }

    // `sub` itself must not get the multi storage scope.
    const subTok = tokens.find(t => t.text === 'sub');
    assert.ok(subTok && !subTok.scopes.includes('storage.type.sub.multi'),
        'storage.type.sub.multi must not be applied to "sub"');

    // Without the module, `multi sub` is not highlighted as the keyword.
    const withoutModule = [
        'multi sub max($x) { return $x; }',
    ].join('\n');
    const plainTokens = tokenize(grammar, withoutModule);
    const leaked = plainTokens.find(t => t.scopes.includes('storage.type.sub.multi'));
    assert.ok(
        !leaked,
        `storage.type.sub.multi must not apply without Syntax::Keyword::MultiSub, got on "${leaked && leaked.text}"`
    );

    console.log('syntax_multisub: all checks passed');
})().catch(err => {
    console.error(`syntax_multisub FAILED: ${err.message}`);
    process.exit(1);
});
