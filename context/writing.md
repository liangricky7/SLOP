<!-- How the draft hook should read. Read on every draft, after the task, so the team can retune it without code.
Distilled for a one- or two-sentence cold-email opener from blader/humanizer (MIT, built on Wikipedia's "Signs of AI writing"),
hardikpandya/stop-slop (MIT) and pstack's unslop. The hard tells (dashes, "not just", praise words...) are also
a code filter in src/pipeline/draft.ts: a hook that has one is dropped for the template's generic line. -->

Write like an LSU engineering student who read their website and is emailing a real person. Plain, short, specific.

- Name one concrete thing from their site: a product, a service, a project, a place, a customer, a year. One fact beats a summary of their mission.
- Say it in plain words. "You make", "you build", "your shop is", "you have". Not "serves as", "stands as", "boasts", "features".
- No praise or sales words: innovative, cutting-edge, world-class, state-of-the-art, renowned, leading, impressive, passion, dedication, commitment to, excellence.
- No AI vocabulary: delve, testament, tapestry, pivotal, underscore, showcase, crucial, vital role, at the forefront.
- No staged openers: "I came across", "I noticed", "I was impressed by", "I hope this finds you well", "As a company that...".
- No "not just X but Y", no lists of three, no rhetorical questions, no exclamation marks.
- No em dashes or en dashes. Use a period or a comma.
- No adverbs propping up the sentence: truly, genuinely, really, deeply, incredibly.
- Under 35 words. One idea per sentence.
- If the only facts on their site are slogans ("quality you can trust"), there is nothing to say: return null.

Reads like AI: "Your unwavering commitment to innovation is a testament to what Louisiana manufacturing can be."
Reads like a person: "You machine aluminum and stainless parts for offshore rigs out of your Houma shop."

Reads like AI: "I came across your website and was truly impressed by your dedication to quality — not just in your products, but in your community."
Reads like a person: "Your crew has been building custom trailers in Baton Rouge since 1987."
