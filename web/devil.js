'use strict';
// 꼬마 마왕 = 앱 아이콘의 마왕 그대로(web/icon.svg에서 뽑아 붙여 넣음). 얼굴만 기분에 따라 바꾼다.
// mood: happy(상승) / calm(보합) / cry(하락) / sleep(장 마감) / worry(정지·손실 한도 근접)
(() => {
  const ART = "<defs><radialGradient id=\"dv-bg\" cx=\"50%\" cy=\"45%\" r=\"70%\"><stop offset=\"0\" stop-color=\"#dcfbea\"/><stop offset=\"1\" stop-color=\"#5fcf9f\"/></radialGradient><radialGradient id=\"dv-skin\" cx=\"38%\" cy=\"28%\" r=\"80%\"><stop offset=\"0\" stop-color=\"#ff8a80\"/><stop offset=\".45\" stop-color=\"#f2443f\"/><stop offset=\"1\" stop-color=\"#c41f26\"/></radialGradient><linearGradient id=\"dv-hornG\" x1=\"0\" y1=\"1\" x2=\"0\" y2=\"0\"><stop offset=\"0\" stop-color=\"#d1262d\"/><stop offset=\"1\" stop-color=\"#ff8f86\"/></linearGradient><linearGradient id=\"dv-metal\" x1=\"0\" y1=\"0\" x2=\"0\" y2=\"1\"><stop offset=\"0\" stop-color=\"#8d96a8\"/><stop offset=\".5\" stop-color=\"#4b5263\"/><stop offset=\"1\" stop-color=\"#2c313d\"/></linearGradient><radialGradient id=\"dv-gold\" cx=\"38%\" cy=\"30%\" r=\"80%\"><stop offset=\"0\" stop-color=\"#fff0a3\"/><stop offset=\".5\" stop-color=\"#ffc933\"/><stop offset=\"1\" stop-color=\"#e59a0c\"/></radialGradient></defs>  <g stroke=\"#4a1606\" stroke-width=\"7\" stroke-linejoin=\"round\" stroke-linecap=\"round\"><path d=\"M326 426 C380 456 440 456 462 432\" fill=\"none\" stroke-width=\"9\"/><path d=\"M462 432 C450 428 446 418 450 404 C462 408 472 402 478 390 C486 408 482 428 462 432 Z\" fill=\"url(#dv-hornG)\"/><path d=\"M168 300 C130 280 104 260 92 230 C108 238 116 236 124 228 C128 244 138 248 146 246 C146 262 156 270 170 272 Z\" fill=\"#e0353a\"/><path d=\"M344 300 C382 280 408 260 420 230 C404 238 396 236 388 228 C384 244 374 248 366 246 C366 262 356 270 342 272 Z\" fill=\"#e0353a\"/><ellipse cx=\"214\" cy=\"438\" rx=\"30\" ry=\"16\" fill=\"#d42f33\"/><ellipse cx=\"298\" cy=\"438\" rx=\"30\" ry=\"16\" fill=\"#d42f33\"/><path d=\"M182 138 C170 104 176 74 196 52 C204 86 222 108 236 116 Z\" fill=\"url(#dv-hornG)\"/><path d=\"M330 138 C342 104 336 74 316 52 C308 86 290 108 276 116 Z\" fill=\"url(#dv-hornG)\"/><path d=\"M256 98 C346 98 384 160 380 226 C378 262 362 286 348 298 C370 332 368 400 334 432 L178 432 C144 400 142 332 164 298 C150 286 134 262 132 226 C128 160 166 98 256 98 Z\" fill=\"url(#dv-skin)\"/><path d=\"M344 316 C372 330 384 356 378 378\" fill=\"none\" stroke-width=\"30\" stroke=\"#4a1606\"/><path d=\"M344 316 C372 330 384 356 378 378\" fill=\"none\" stroke-width=\"18\" stroke=\"#e8393b\"/><circle cx=\"398\" cy=\"358\" r=\"58\" fill=\"url(#dv-gold)\" stroke-width=\"8\"/><circle cx=\"398\" cy=\"358\" r=\"42\" fill=\"none\" stroke=\"#c47c06\" stroke-width=\"5\"/><path d=\"M374 338 L386 380 L398 348 L410 380 L422 338 M368 356 L428 356\" fill=\"none\" stroke=\"#7a4300\" stroke-width=\"8\"/><circle cx=\"352\" cy=\"386\" r=\"16\" fill=\"#f04a4a\"/><path d=\"M170 312 C132 316 110 300 106 268\" fill=\"none\" stroke-width=\"32\" stroke=\"#4a1606\"/><path d=\"M170 312 C132 316 110 300 106 268\" fill=\"none\" stroke-width=\"20\" stroke=\"#ea3d3f\"/><path d=\"M128 312 C126 290 150 284 160 300\" fill=\"#f25a55\" stroke-width=\"5\"/><circle cx=\"104\" cy=\"256\" r=\"16\" fill=\"#f04a4a\"/></g>  <ellipse cx=\"256\" cy=\"372\" rx=\"58\" ry=\"44\" fill=\"#ff9d8f\" opacity=\".55\"/>";
  const SHINE = "<ellipse cx=\"208\" cy=\"138\" rx=\"30\" ry=\"14\" fill=\"#fff\" opacity=\".35\" transform=\"rotate(-20 208 138)\"/>";
  const EYES = "<ellipse cx=\"212\" cy=\"208\" rx=\"17\" ry=\"22\" fill=\"#2a0c05\"/><ellipse cx=\"300\" cy=\"208\" rx=\"17\" ry=\"22\" fill=\"#2a0c05\"/><circle cx=\"218\" cy=\"200\" r=\"6.5\" fill=\"#fff\"/><circle cx=\"306\" cy=\"200\" r=\"6.5\" fill=\"#fff\"/><circle cx=\"207\" cy=\"216\" r=\"3\" fill=\"#fff\"/><circle cx=\"295\" cy=\"216\" r=\"3\" fill=\"#fff\"/>";
  const CHEEKS = "<ellipse cx=\"180\" cy=\"248\" rx=\"22\" ry=\"12\" fill=\"#ffb3c1\" opacity=\".9\"/><ellipse cx=\"332\" cy=\"248\" rx=\"22\" ry=\"12\" fill=\"#ffb3c1\" opacity=\".9\"/>";
  const FACE = {
    happy: EYES + CHEEKS + "<path d=\"M230 240 Q256 244 282 240 Q280 276 256 278 Q232 276 230 240 Z\" fill=\"#5a1406\" stroke=\"#4a1606\" stroke-width=\"5\" stroke-linejoin=\"round\"/><path d=\"M240 266 Q256 252 272 266 Q266 276 256 277 Q246 276 240 266 Z\" fill=\"#ff6f91\"/><path d=\"M238 242 L244 252 L250 243 Z M274 242 L268 252 L262 243 Z\" fill=\"#fff\"/>",
    calm: EYES + CHEEKS + '<path d="M232 248 Q256 268 280 248" fill="none" stroke="#2a0c05" stroke-width="8" stroke-linecap="round"/>',
    cry: CHEEKS + '<path d="M192 204 Q212 224 232 204M280 204 Q300 224 320 204" fill="none" stroke="#2a0c05" stroke-width="9" stroke-linecap="round"/>'
      + '<path class="dv-tear" d="M206 226 q-12 20 0 30 q12 -10 0 -30z" fill="#5db8ff" stroke="#2b6fb0" stroke-width="3"/>'
      + '<path class="dv-tear dv-tear2" d="M306 226 q-12 20 0 30 q12 -10 0 -30z" fill="#5db8ff" stroke="#2b6fb0" stroke-width="3"/>'
      + '<path d="M232 272 Q256 248 280 272" fill="none" stroke="#2a0c05" stroke-width="8" stroke-linecap="round"/>',
    sleep: CHEEKS + '<path d="M194 212 H230M282 212 H318" stroke="#2a0c05" stroke-width="9" stroke-linecap="round"/>'
      + '<ellipse cx="256" cy="258" rx="10" ry="8" fill="#5a1406"/>'
      + '<text class="dv-z" x="388" y="120" font-size="80" font-weight="800" fill="#7a68d8" stroke="#fff" stroke-width="4" paint-order="stroke">z</text>',
    worry: EYES + CHEEKS + '<path d="M228 262 q14 -14 28 0 t28 0" fill="none" stroke="#2a0c05" stroke-width="8" stroke-linecap="round"/>'
      + '<path d="M360 150 q-14 24 0 34 q14 -10 0 -34z" fill="#9ed8ff" stroke="#2b6fb0" stroke-width="3"/>',
  };
  // 화면마다 다른 소품. 그림은 그대로 두고 위에 얹는다
  const L = 'stroke="#2a0c05" stroke-width="8" stroke-linejoin="round" stroke-linecap="round"';
  const GEAR = {
    crown: `<g ${L}><path d="M196 122 L188 58 L226 86 L256 40 L286 86 L324 58 L316 122 Q256 104 196 122 Z" fill="#ffc933"/><circle cx="256" cy="88" r="9" fill="#f2443f" stroke-width="5"/></g>`,
    glasses: `<g ${L} fill="#fff" fill-opacity=".28"><circle cx="212" cy="208" r="36"/><circle cx="300" cy="208" r="36"/><path d="M247 202 q9 -8 18 0M176 200 L142 190M336 200 L370 190" fill="none"/></g>`,
    scope: `<g ${L} transform="rotate(-28 104 250)"><rect x="88" y="226" width="56" height="34" rx="8" fill="#8a5a2b"/><rect x="38" y="220" width="56" height="46" rx="8" fill="#c98a2e"/><rect x="4" y="212" width="40" height="62" rx="10" fill="#ffc933"/><path d="M12 224 v38" stroke="#fff" stroke-width="6"/></g><circle cx="106" cy="262" r="17" fill="#f04a4a" ${L}/>`,
    cap: `<g ${L}><path d="M178 116 Q256 84 334 116 L334 92 L178 92 Z" fill="#3f2f86"/><path d="M256 30 L388 76 L256 122 L124 76 Z" fill="#6b4fd8"/><path d="M256 76 L374 90 L374 136" fill="none" stroke="#ffc933" stroke-width="7"/><circle cx="374" cy="142" r="10" fill="#ffc933" stroke-width="5"/></g>`,
    blade: `<g ${L}><path d="M92 226 L84 96 L104 62 L124 96 L116 226 Z" fill="#dfe6f2"/><path d="M104 84 V214" stroke="#9aa6bb" stroke-width="6"/><path d="M64 222 H144 L138 244 H70 Z" fill="#ffc933"/><circle cx="104" cy="262" r="18" fill="#f04a4a"/></g>`,
    band: `<path d="M152 160 Q256 126 360 160 L364 184 Q256 150 148 184 Z" fill="#6b4fd8" ${L}/><path d="M262 134 L246 156 H258 L250 174 L272 150 H259 Z" fill="#ffd84d"/>`,
    chest: `<g ${L}><path d="M82 380 Q82 346 118 346 H190 Q226 346 226 380 V396 H82 Z" fill="#b8742c"/><rect x="82" y="392" width="144" height="60" rx="6" fill="#d08a38"/><path d="M96 390 q14 -18 30 -4 q12 -16 30 0 q14 -14 34 4" fill="#ffd84d" stroke-width="6"/><rect x="140" y="386" width="28" height="32" rx="6" fill="#ffc933" stroke-width="6"/></g>`,
    scroll: `<g ${L}><path d="M66 150 H142 V272 H66 Z" fill="#fff3d6"/><rect x="54" y="136" width="100" height="24" rx="12" fill="#e9c98c"/><rect x="54" y="262" width="100" height="24" rx="12" fill="#e9c98c"/><path d="M82 182 H126M82 204 H126M82 226 H110" stroke="#a9793a" stroke-width="7"/></g><circle cx="146" cy="258" r="16" fill="#f04a4a" ${L}/>`,
    helmet: `<g ${L}><path d="M150 146 Q154 62 256 58 Q358 62 362 146 Z" fill="#ffc933"/><path d="M232 62 Q256 52 280 62 V138 H232 Z" fill="#ffdc6b"/><path d="M128 146 Q256 118 384 146 Q388 164 370 164 Q256 138 142 164 Q124 164 128 146 Z" fill="#f0ae1c"/></g>`,
  };
  Object.assign(GEAR, {   // 보물 상자에서 나오는 꾸미기
    santa: `<g ${L}><path d="M168 132 Q176 40 268 34 Q340 34 392 108 Q352 92 332 98 L346 132 Z" fill="#e5383f"/><circle cx="396" cy="118" r="20" fill="#fff"/><rect x="146" y="118" width="220" height="38" rx="19" fill="#fff"/></g>`,
    flower: `<g ${L} stroke-width="6"><path d="M150 150 Q256 104 362 150" fill="none" stroke="#2f9f73" stroke-width="12"/>${[[166, 144, '#ff8fb1'], [210, 124, '#fff'], [256, 116, '#ffc933'], [302, 124, '#fff'], [346, 144, '#ff8fb1']].map(([x, y, c]) => `<circle cx="${x}" cy="${y - 12}" r="11" fill="${c}"/><circle cx="${x - 12}" cy="${y + 2}" r="11" fill="${c}"/><circle cx="${x + 12}" cy="${y + 2}" r="11" fill="${c}"/><circle cx="${x}" cy="${y - 2}" r="7" fill="#f0a020" stroke-width="4"/>`).join('')}</g>`,
    shades: `<g ${L}><path d="M168 186 H248 L242 232 Q208 246 176 230 Z M264 186 H344 L336 230 Q304 246 270 232 Z" fill="#1c1530"/><path d="M244 192 H268" fill="none"/><path d="M182 198 L202 224M280 198 L300 224" stroke="#8f7be8" stroke-width="7"/></g>`,
    stache: `<path d="M256 242 Q236 222 212 238 Q200 246 188 236 Q194 266 226 264 Q246 262 256 250 Q266 262 286 264 Q318 266 324 236 Q312 246 300 238 Q276 222 256 242 Z" fill="#4a2a14" ${L} stroke-width="5"/>`,
    wand: `<g ${L}><path d="M104 262 L104 130" stroke="#8a5a2b" stroke-width="16"/><path d="M104 60 L118 96 L156 98 L126 122 L136 160 L104 138 L72 160 L82 122 L52 98 L90 96 Z" fill="#ffd84d"/><circle cx="104" cy="262" r="17" fill="#f04a4a"/></g>`,
    bow: `<g ${L}><path d="M256 308 L206 284 V334 Z M256 308 L306 284 V334 Z" fill="#6b4fd8"/><circle cx="256" cy="308" r="13" fill="#ffc933"/></g>`,
    scarf: `<g ${L}><path d="M168 290 Q256 330 344 290 L350 318 Q256 360 162 318 Z" fill="#2f9f73"/><path d="M206 332 L196 400 L238 402 L242 338 Z" fill="#4fc394"/></g>`,
  });
  const BACK = {   // 몸 뒤에 그린다
    cape: `<path d="M176 280 Q256 250 336 280 L402 446 Q366 428 340 448 Q300 430 256 450 Q212 430 172 448 Q146 428 110 446 Z" fill="#6b4fd8" ${L}/>`,
    wings: `<g fill="#fff" ${L}><path d="M172 290 Q96 210 84 300 Q92 296 100 304 Q88 330 104 342 Q114 334 122 340 Q130 366 176 344 Z"/><path d="M340 290 Q416 210 448 280 Q438 278 430 288 Q440 312 424 326 Q412 320 404 330 Q392 360 336 344 Z"/></g>`,
  };
  const LOOK = { sword: ['band', 'blade'] };   // 매매 화면 차림
  let n = 0;
  function svg(mood = 'calm', label = '', gear = '') {
    const m = FACE[mood] ? mood : 'calm', k = `dv${++n}-`;   // 그림마다 그라데이션 id를 따로: 숨은 탭의 같은 id를 가리키면 색이 안 나온다
    const wear = [].concat(gear || []).flatMap((g) => LOOK[g] || g), draw = (set) => wear.map((g) => set[g] || '').join('');
    return `<svg class="devil dv-${m}" viewBox="78 40 420 420" role="img" aria-label="${label || '마왕'}">${draw(BACK)}${ART.replaceAll('dv-', k)}<g>${FACE[m]}</g>${SHINE}${draw(GEAR)}</svg>`;
  }
  // 꼬마 천사 = 같은 몸에 색만 바꾸고, 뿔·꼬리·박쥐 날개 대신 고리와 깃털 날개. 내린 봉(음봉)을 맡는다
  const HEX = { '#ff8a80': '#ffffff', '#f2443f': '#d9ecff', '#c41f26': '#8fbcf0', '#d42f33': '#a9cdf5', '#e8393b': '#bcdcfb', '#ea3d3f': '#bcdcfb', '#f25a55': '#d9ecff', '#f04a4a': '#cfe5fd', '#ff9d8f': '#ffffff', '#4a1606': '#21406e' };
  const ANGEL = ART.replace(/<path d="(?:M326 426|M462 432|M168 300|M344 300|M182 138|M330 138)[^>]*\/>/g, '').replace(/#[0-9a-f]{6}/g, (c) => HEX[c] || c);
  const HALO = '<ellipse cx="256" cy="66" rx="62" ry="17" fill="none" stroke="#21406e" stroke-width="21"/><ellipse cx="256" cy="66" rx="62" ry="17" fill="none" stroke="#ffd84d" stroke-width="11"/><path d="M214 118 Q232 84 262 104 Q288 82 304 116 Q284 130 256 118 Q234 132 214 118 Z" fill="#ffe08a" stroke="#21406e" stroke-width="7" stroke-linejoin="round"/>';
  const WINGS = BACK.wings.replaceAll('#2a0c05', '#21406e');
  function angel(mood = 'calm', label = '', crown = false) {
    const m = FACE[mood] ? mood : 'calm', k = `dv${++n}-`;
    return `<svg class="devil dv-${m}" viewBox="78 40 420 420" role="img" aria-label="${label || '천사'}"><g transform="translate(-77 -112) scale(1.3)">${WINGS}</g>${ANGEL.replaceAll('dv-', k)}<g>${FACE[m]}</g>${HALO}${crown ? GEAR.crown : ''}</svg>`;
  }
  // 차트 위에 얹는 얼굴: 그림은 한 번만 만들어 두고 <use>로 불러 쓴다(1분봉은 2초마다 다시 그려서 가벼워야 한다)
  const NS = 'http://www.w3.org/2000/svg', bank = document.createElementNS(NS, 'svg');
  bank.setAttribute('width', 0); bank.setAttribute('height', 0); bank.setAttribute('aria-hidden', 'true'); bank.style.position = 'absolute';   // display:none이면 그라데이션 색이 사라진다
  bank.innerHTML = `<symbol id="mk-up" viewBox="118 40 276 262">${ART.replaceAll('dv-', 'mku-')}${FACE.happy}</symbol><symbol id="mk-down" viewBox="118 40 276 262">${ANGEL.replaceAll('dv-', 'mkd-')}${FACE.happy}${HALO}</symbol>`;
  document.body.append(bank);
  function mark(up, x, y, size) {
    const u = document.createElementNS(NS, 'use');
    for (const [k, v] of Object.entries({ href: up ? '#mk-up' : '#mk-down', x: (x - size / 2).toFixed(1), y: (y - size / 2).toFixed(1), width: size, height: size, class: 'ch-face' })) u.setAttribute(k, v);
    return u;
  }
  window.Devil = { svg, angel, mark };
})();
