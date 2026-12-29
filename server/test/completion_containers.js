// Regression test for issue #18: $foo[ and $foo{ completions for arrays and hashes.
// Run with: npx tsc -p server && node server/test/completion_containers.js
const assert = require("assert");
const { TextDocument } = require("../node_modules/vscode-languageserver-textdocument");
const { getCompletions } = require("../out/completion.js");
const { PerlSymbolKind, ElemSource } = require("../out/types.js");

const uri = "file:///tmp/completion_containers.pl";

function elem(name) {
    return {
        name: name,
        type: PerlSymbolKind.LocalVar,
        typeDetail: "",
        uri: uri,
        package: "main",
        line: 1,
        lineEnd: 1,
        value: "",
        source: ElemSource.parser,
    };
}

// Symbols as the parser would record them: @foo and %foo exist, $foo is a scalar, @bar has no hash.
const names = ["$foo", "@foo", "%foo", "@bar", "$bar"];
const perlDoc = {
    elems: new Map(names.map((n) => [n, [elem(n)]])),
    canonicalElems: new Map(),
    autoloads: new Map(),
    imported: new Map(),
    parents: new Map(),
    uri: uri,
};

function complete(text) {
    const doc = TextDocument.create(uri, "perl", 1, text);
    const position = doc.positionAt(text.length);
    return getCompletions({ textDocument: { uri: uri }, position: position }, perlDoc, doc, new Map());
}

const labels = (items) => items.map((i) => i.label);

// 1. Typing $fo offers $foo[ (from @foo) and $foo{ (from %foo), inserted over the typed text.
{
    const items = complete("print $fo");
    const L = labels(items);
    assert.ok(L.includes("$foo["), "missing $foo[ completion for @foo; got: " + L.join(" "));
    assert.ok(L.includes("$foo{"), "missing $foo{ completion for %foo; got: " + L.join(" "));
    const item = items.find((i) => i.label === "$foo[");
    assert.equal(item.textEdit.newText, "$foo[", "$foo[ must insert the bracket");
    assert.deepEqual(item.textEdit.range, {
        start: { line: 0, character: 6 },
        end: { line: 0, character: 9 },
    }, "$foo[ must replace the typed $fo");
}

// 2. Only the container that exists is offered: @bar has no hash, so there is no $bar{.
{
    const L = labels(complete("print $ba"));
    assert.ok(L.includes("$bar["), "missing $bar[ completion; got: " + L.join(" "));
    assert.ok(!L.includes("$bar{"), "unexpected $bar{ completion for a name with no hash; got: " + L.join(" "));
}

// 3. A bare $ must not flood the list with every array and hash.
{
    const L = labels(complete("print $"));
    const flooded = L.filter((l) => /^\$\w+[\[{]$/.test(l));
    assert.deepEqual(flooded, [], "bare $ offered element completions: " + flooded.join(" "));
}

// 4. The same names are offered for @ as for $ (both come from the same element set and goodMatch filter).
{
    const at = labels(complete("print @fo"));
    const dollar = labels(complete("print $fo"));
    assert.ok(at.includes("@foo"), "missing @foo completion for @fo; got: " + at.join(" "));
    assert.ok(dollar.includes("$foo["), "missing $foo[ completion for $fo; got: " + dollar.join(" "));
}

console.log("completion_containers: all checks passed");
