import { getActiveGames, type GameDefinition } from "../domain/game";
import { socialImage } from "../shared/social-image";

const origin = "https://pulbase.com";
const games = getActiveGames();
const gamePath = (game: GameDefinition) => `/games/${game.slug}`;
const escape = (value: string) => value.replace(/[&<>"']/g, character =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]!);
const list = (items: string[]) => `<ul>${items.map(item => `<li>${escape(item)}</li>`).join("")}</ul>`;
const gameLinks = (current?: GameDefinition) => `<ul class="game-links">${games.filter(game => game !== current).map(game => {
  const artwork = socialImage(game.id, origin);
  return `<li><a href="${gamePath(game)}">
    <img src="${escape(new URL(artwork.url).pathname)}" alt="" loading="lazy" width="${artwork.width}" height="${artwork.height}">
    <span class="game-link-copy"><strong>${escape(game.title)} <span aria-hidden="true">↗</span></strong>
    <span>${escape(game.localizedTitle)}</span><span>${escape(game.description)}</span></span>
  </a></li>`;
}).join("")}</ul>`;

function gameActions(game: GameDefinition) {
  return `<div class="guide-actions"><a class="guide-button" href="/?game=${encodeURIComponent(game.id)}">このゲームで遊ぶ</a>
    <a class="guide-secondary" href="/#showcase-${escape(game.id)}">観戦状況を見る <span aria-hidden="true">→</span></a></div>`;
}

const about = {
  title: "PULBASE（パルベース）とは",
  description: "PULBASE（パルベース）は、デモを眺めてゲームを探し、自分で遊んだり、誰かのプレイをライブで観戦したりできるオンラインゲームセンターです。",
  body: () => `<section><h2>見て回る、遊ぶ、観戦する</h2>
    <dl class="guide-facts"><dt>見て回る</dt><dd>トップページには、ゲームごとにデモやライブの画面が並びます。気になるゲームを見つけたら、その場で遊び方を確認できます。</dd>
    <dt>遊ぶ</dt><dd>気になったゲームの「遊ぶ」から始められます。ダウンロードは不要です。</dd>
    <dt>観戦する</dt><dd>プレイ中の筐体があるときは「観戦する」からライブを見られます。自分の筐体から観戦リンクを共有して、友だちを招くこともできます。</dd></dl>
    <p class="guide-note"><strong>無料ベータ</strong>：無料クレジットでソロプレイができ、観戦はクレジット不要です。対人戦・協力プレイは対象外です。</p></section>
    <section><h2>登録・端末について</h2><p>ユーザー登録せずゲストで始められます。プレイ中の筐体は公開され、ほかの利用者が観戦できます。ゲストのデータはブラウザに紐づくため、サイトデータの削除に注意してください。</p><p>PCのプレイはChrome、iPhoneの観戦はSafariを目安にしてください。スマホのプレイは試験対応です。無料付与の条件と端末の注意は<a href="/guide">利用ガイド</a>で確認できます。</p></section><section><h2>ゲームを選ぶ</h2>${gameLinks()}</section>`,
};

const guide = {
  title: "はじめての方へ：プレイ・観戦ガイド",
  description: "PULBASEでゲームを始める方法、ライブ観戦、無料クレジット、PC・スマホの使い方を紹介します。",
  body: () => `<nav class="guide-jumps" aria-label="このページの目次">
    <a href="#play">プレイ</a><a href="#watch">観戦</a><a href="#credits">クレジット</a><a href="#devices">対応端末</a>
    </nav><section id="play"><h2>ゲストでゲームを始める</h2><p>ユーザー登録せず遊べます。現在は無料ベータのソロプレイ（DOT WAVEはCPU戦）と観戦に対応し、対人戦・協力プレイは対象外です。プレイ中の筐体はほかの利用者に公開されます。</p><ol class="guide-steps">
    <li><strong>ゲームを選ぶ</strong><span>トップで遊びたいゲームの「遊ぶ」を選びます。</span></li>
    <li><strong>初回はクレジットを受け取る</strong><span>画面の案内に沿って無料クレジットを受け取ります。</span></li>
    <li><strong>開始を確認する</strong><span>ゲーム開始ボタンを押し、クレジットの使用を確認するとプレイが始まります。</span></li></ol>
    <p class="guide-note">確認画面でキャンセルした場合は消費しません。</p></section>
    <section id="watch"><h2>ライブで観戦する</h2><p>トップで「LIVE」と表示されているゲームの「観戦する」を選びます。プレイ中の筐体がなければ観戦ボタンは押せません。観戦にログインやクレジットは不要です。</p></section>
    <section id="credits"><h2>無料クレジットの仕組み</h2><dl class="guide-facts">
    <dt>最初に何枚もらえる？</dt><dd>初回受け取りで5枚。初めてユーザー登録すると追加で5枚もらえます。</dd>
    <dt>何枚使う？</dt><dd>新しいプレイやリトライは1回につき1枚。無料ベータ中は購入できません。</dd>
    <dt>いつ補充される？</dt><dd>無料付与を受けたことがある場合、日本時間で1日1回、利用時の残高が3枚未満なら3枚まで補充されます。未訪問日の分は貯まりません。</dd></dl>
    <p>ゲストのデータはブラウザに紐づきます。サイトデータを消したり、プライベートブラウズを終了したりすると、同じゲストに戻れないことがあります。</p></section>
    <section id="devices"><h2>PC・スマホでの利用</h2><p>PCで遊ぶ場合はChromeを、iPhoneで観戦する場合はSafariを目安にしてください。スマホでのプレイは試験対応で、端末やブラウザによって動作が異なります。操作方法は各ゲームの紹介に掲載しています。</p>
    <p>SNS内ブラウザでうまく動かない場合は、端末の通常のブラウザで開いてください。感想や不具合はトップページ下部のフォームから送れます。</p></section>
    <section><h2>ゲーム別の遊び方</h2>${gameLinks()}</section>`,
};

const highlights: Readonly<Record<string, { intro: string; first: string; mistake: string; watch: string; caption: string }>> = {
  "buzz-barrier": {
    intro: "敵弾をギリギリでかすり、レベルアップの無敵シールドを武器にボスへ体当たりするソロシューティング。最初の攻め方、低速移動の使いどころ、観戦時のシールドの見方を紹介します。",
    first: "まずは最初のボスで、弾をかすってレベルアップし、無敵シールドを1回当てることを目指しましょう。",
    mistake: "シールドがないままボスに突っ込むと危険です。弾のすき間を保ち、細かい位置合わせにはShiftの低速移動を使いましょう。",
    caption: "参考プレイ画面：白い無敵シールドが出ている場面。シールドの出現を攻めに移る目印にします。",
    watch: "弾幕のすき間を縫っていた自機が、シールドが出た瞬間にボスへ向きを変えるところに注目。避ける時間と攻める時間が一気に入れ替わります。",
  },
  "dot-wave": {
    intro: "聞いたリズムをボタンで返し、攻撃と防御を交互に行うリズムゲームです。無料ベータはCPU戦。最初の入力のコツと、音符・シールドで攻防を追う観戦の見方を紹介します。",
    first: "まずはCPU戦の最初のステージで、お手本を聞いてから同じリズムを入力する流れを覚えましょう。",
    mistake: "お手本の途中から入力するとリズムを取り違えやすくなります。音を出し、聞く時間と入力する時間を分けてみましょう。",
    caption: "参考プレイ画面：音符とシールドで攻防を表すリズムゲーム。実際のリズムは音を出して確認してください。",
    watch: "攻める番は音符の弾、守る番はシールドに注目。リズムに合わせた入力が、攻防にどうつながるかを追ってみましょう。",
  },
  "deep-sea-salvage": {
    intro: "潜水艦を操り、生物に近づいて調査しながら海の奥へ進むソロ探索ゲーム。魚の自動調査と電力補充、深度・POWERを見ながら進むコツを紹介します。",
    first: "最初は近くの魚に近づき、自動調査で電力を補充してから深い場所へ進みましょう。",
    mistake: "下へ急ぐだけでは電力が尽きます。POWERの残量を見て魚の調査を挟み、水流や高速魚を避けて進みましょう。",
    caption: "参考プレイ画面：潜水艦で魚を調査する海中探索。深度とPOWERを見ながら次の調査先を選びます。",
    watch: "深度と電力、潜水艦が次に向かう魚に注目。水流や高速魚を避けながら、どこで調査して電力を補うかが見どころです。",
  },
};

function gamePage(game: GameDefinition) {
  const instructions = game.instructions;
  const highlight = highlights[game.id];
  return {
    title: `${game.title}（${game.localizedTitle}）の遊び方`,
    description: highlight?.intro ?? game.description,
    body: () => `${game.promoVideoUrl ? `<details class="guide-demo"><summary>デモ動画を見る</summary><video controls playsinline preload="none" poster="${escape(game.promoPosterUrl)}" src="${escape(game.promoVideoUrl)}" aria-label="${escape(game.title)}のデモ動画"></video></details>` : ""}
      ${instructions ? `<section><h2>基本ルール</h2><dl>
      <dt>目標</dt><dd>${escape(instructions.objective)}</dd><dt>遊び方</dt><dd>${escape(instructions.action)}</dd><dt>終了条件</dt><dd>${escape(instructions.ending)}</dd></dl>
      <div class="guide-controls"><div><h3>PCでの操作</h3>${list(instructions.desktop)}</div><div><h3>スマホでの操作</h3>${list(instructions.mobile)}</div></div></section>
      ${highlight ? `<section><h2>${escape(game.localizedTitle)}で最初に目指すこと</h2><p>${escape(highlight.first)}</p><h3>よくある失敗と対策</h3><p>${escape(highlight.mistake)}</p>${list(instructions.tips)}</section>` : ""}` : ""}
      ${highlight ? `<section><h2>観戦の見どころ</h2><p>${escape(highlight.watch)}</p><p>ライブがないときは、トップページのデモを見られます。</p></section>` : ""}
      <section><h2>ほかのゲームを見る</h2>${gameLinks(game)}</section>`,
  };
}

export function publicGuideResponse(request: Request, indexable: boolean): Response | null {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const game = games.find(entry => gamePath(entry) === path);
  const isGuide = path === "/about" || path === "/guide" || path === "/games" || path.startsWith("/games/");
  if (!isGuide && path !== "/robots.txt" && path !== "/sitemap.xml") return null;
  const headers = new Headers(indexable ? undefined : { "X-Robots-Tag": "noindex, nofollow" });
  if (!["GET", "HEAD"].includes(request.method)) return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
  const respond = (body: string, contentType: string, status = 200) => {
    headers.set("Content-Type", `${contentType}; charset=utf-8`);
    return new Response(request.method === "HEAD" ? null : body, { status, headers });
  };
  if (path === "/robots.txt") return respond(indexable
    ? `User-agent: *\nDisallow: /api/\nDisallow: /operator/\nSitemap: ${origin}/sitemap.xml\n`
    : "User-agent: *\nDisallow: /\n", "text/plain");
  if (path === "/sitemap.xml") {
    if (!indexable) return respond("Not found", "text/plain", 404);
    const entries = ["/", "/about", "/guide", ...games.map(gamePath)];
    return respond(`<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${entries.map(entry => `<url><loc>${origin}${entry}</loc></url>`).join("")}</urlset>`, "application/xml");
  }

  const image = socialImage(game?.id ?? "", origin);
  const page = game ? gamePage(game) : path === "/about" ? about : path === "/guide" ? guide : null;
  if (!page) {
    headers.set("X-Robots-Tag", "noindex");
    return respond('<!doctype html><html lang="ja"><meta charset="utf-8"><title>ページが見つかりません | PULBASE</title><h1>ページが見つかりません</h1><a href="/">ゲーム一覧へ</a></html>', "text/html", 404);
  }
  if (url.pathname !== path) return new Response(null, { status: 308, headers: { Location: path + url.search } });
  const canonical = origin + path;
  const title = escape(`${page.title} | PULBASE`);
  const description = escape(page.description);
  const structuredData = JSON.stringify({
    "@context": "https://schema.org",
    "@type": "WebPage",
    url: canonical,
    name: page.title,
    description: page.description,
    inLanguage: "ja",
    isPartOf: { "@type": "WebSite", name: "PULBASE", url: origin + "/" },
  }).replace(/</g, "\\u003c");
  const indexMeta = indexable ? "" : '<meta name="robots" content="noindex, nofollow">';
  const aboutLink = path === "/about" ? ' aria-current="page"' : "";
  const guideLink = path === "/guide" ? ' aria-current="page"' : "";
  return respond(`<!doctype html>
<html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title><meta name="description" content="${description}"><link rel="canonical" href="${canonical}">${indexMeta}
<meta property="og:type" content="website"><meta property="og:site_name" content="PULBASE"><meta property="og:locale" content="ja_JP">
<meta property="og:title" content="${title}"><meta property="og:description" content="${description}"><meta property="og:url" content="${canonical}">
<meta property="og:image" content="${escape(image.url)}"><meta property="og:image:alt" content="${escape(image.alt)}"><meta name="twitter:card" content="summary_large_image">
<link rel="icon" href="/brand/favicon.svg" type="image/svg+xml"><link rel="stylesheet" href="/public-guides.css">
<script type="application/ld+json">${structuredData}</script></head><body>
<header><a class="guide-logo" href="/"><img src="/brand/pulbase-wordmark.svg" alt="PULBASE トップ" width="168" height="32"></a>
<nav aria-label="サイト案内"><a href="/about"${aboutLink}>PULBASEとは</a><a href="/guide"${guideLink}>はじめての方へ</a></nav></header>
<main><article><div class="guide-intro${game ? " guide-intro-game" : ""}"><div class="guide-intro-copy">
<p class="guide-kicker">${game ? "ゲーム紹介" : path === "/about" ? "GAME CENTER ONLINE" : "PULBASE 入門ガイド"}</p>
<h1>${escape(game?.title ?? (path === "/about" ? "PULBASEとは" : "はじめての方へ"))}</h1>
${game ? `<p class="guide-game-reading">${escape(game.localizedTitle)} <small>v${escape(game.currentVersion)}</small></p>` : ""}
<p>${path === "/about" ? description.replace("観戦", '<span class="guide-no-wrap">観戦</span>') : description}</p>
${game ? gameActions(game) : `<div class="guide-actions"><a class="guide-button" href="/">ゲームを見に行く</a>${path === "/about" ? '<a class="guide-secondary" href="/guide">はじめての方へ →</a>' : ""}</div>`}</div>
${game ? `<figure class="guide-hero-art"><img src="${escape(new URL(image.url).pathname)}" alt="${escape(image.alt)}" width="${image.width}" height="${image.height}"><figcaption>${escape(highlights[game.id]?.caption ?? image.alt)}</figcaption></figure>` : ""}
</div>${page.body()}</article></main>
<footer><a href="/">ゲーム一覧</a><a href="/legal/terms">利用規約</a><a href="/legal/privacy">プライバシーポリシー</a></footer>
</body></html>`, "text/html");
}
