// WIRED — pixel icons, drawn in the spirit of 1995.
// Each icon is a character grid; every character is one pixel of the palette below.
// Usage in HTML: <i class="ico" data-icon="phone" data-scale="2"></i>
(() => {
  const PALETTE = {
    k: '#000000', // outline
    b: '#c8b993', // bone
    w: '#efe6cf', // highlight
    p: '#d6708b', // pink
    P: '#7a3e4f', // dark pink
    g: '#6f6468', // ash
    i: '#d7e3e8', // frosted glass
    I: '#8ea4ad', // glass shade
    s: '#9a9093', // smoke
    c: '#7fe3ff', // cyan
  };

  const phone = [
    '................',
    '..kkkkkkkkkkkk..',
    '.kPppppppppppPk.',
    'kPpkkkkkkkkkkpPk',
    'kpk..........kpk',
    'kkk...kkkk...kkk',
    '.....kbbbbk.....',
    '...kkbbbbbbkk...',
    '..kwbbbbbbbbbk..',
    '..kbPbbPbbPbbk..',
    '..kbbbbbbbbbbk..',
    '.kbbPbbPbbPbbbk.',
    '.kbbbbbbbbbbbbk.',
    '.kggggggggggggk.',
    '.kkkkkkkkkkkkkk.',
    '................',
  ];
  // the same phone, with ringing marks on both sides
  const phonering = phone.map(r => '..' + r + '..');
  [[1, 1], [2, 0], [3, 0], [4, 1], [6, 1], [7, 0], [8, 1],
   [1, 18], [2, 19], [3, 19], [4, 18], [6, 18], [7, 19], [8, 18]].forEach(([y, x]) => {
    phonering[y] = phonering[y].slice(0, x) + 'p' + phonering[y].slice(x + 1);
  });

  // a cigarette, two frames of smoke
  const cig = smoke => [...smoke,
    'kkkkkkkkkkkkkk..',
    'kPPPwwwwwwwwwwpk',
    'kPbPwwwwwwwwwwpk',
    'kkkkkkkkkkkkkk..',
  ];

  const ICONS = {
    phone,
    photo: [
      'kkkkkkkkkkkkkkkk',
      'kwwwwwwwwwwwwwwk',
      'kwPPPPPPPPPPPPwk',
      'kwPPPPPPPPPbbPwk',
      'kwPPPPPPPPPbbPwk',
      'kwPPPPPPPPPPPPwk',
      'kwPPPPPpPPPPPPwk',
      'kwPPPPpppPPPPPwk',
      'kwPPPpppppPPgPwk',
      'kwPPpppppppgggwk',
      'kwwwwwwwwwwwwwwk',
      'kkkkkkkkkkkkkkkk',
    ],
    // an eighth note (an original little drawing), for people in a jam
    note: [
      '...kk..',
      '...kck.',
      '...kcck',
      '...kckk',
      '...kc..',
      '...kc..',
      '.kkkc..',
      'kcccc..',
      'kccck..',
      '.kkk...',
    ],
    mask: [
      '...kkkkkk...',
      '.kkwbbbbbkk.',
      'kwbbbbbbbbbk',
      'kbbbbbbbbbbk',
      'kbkkkbbkkkbk',
      'kbbkkbbkkbbk',
      'kbbbbbbbbbbk',
      'kbbbbbbbbbbk',
      '.kbbbbbbbbk.',
      '.kbbbkkbbbk.',
      '..kbbbbbbk..',
      '...kkbbkk...',
      '.....kk.....',
    ],
    // a crescent, for those who drifted away from the keyboard
    moon: [
      '....kkkk..',
      '..kkbbk...',
      '.kbbbk....',
      '.kbbk.....',
      'kbbbk.....',
      'kbbbk.....',
      'kbbbbk....',
      '.kbbbbkkkk',
      '.kkbbbbbbk',
      '...kkbbkk.',
      '.....kk...',
    ],
    // vodka: tall frosted bottle, long neck, pink cap, white label with a band
    bottle: [
      '...kkk...',
      '...kpk...',
      '...kpk...',
      '...kkk...',
      '...kik...',
      '...kik...',
      '...kik...',
      '..kiIik..',
      '.kiIIIik.',
      'kwiIIIIIk',
      'kwbbbbbIk',
      'kwbpppbIk',
      'kwbbbbbIk',
      'kwiIIIIIk',
      'kwiIIIIIk',
      'kwiIIIIIk',
      '.kkkkkkk.',
    ],
    cig1: cig([
      '............s...',
      '.............s..',
      '............s...',
      '.............s..',
    ]),
    cig2: cig([
      '.............s..',
      '............s...',
      '.............s..',
      '................',
    ]),
    phonering,
    phonepad: phone.map(r => '..' + r + '..'), // same footprint as phonering, without marks
    monitor: [
      '.kkkkkkkkkkkkk..',
      '.kbbbbbbbbbbbk..',
      '.kbkkkkkkkkkbk..',
      '.kbkPPPPPPPkbk..',
      '.kbkPpPPPPPkbk..',
      '.kbkPPPPPPPkbk..',
      '.kbkPPPPPPPkbk..',
      '.kbkkkkkkkkkbk..',
      '.kbbbbbbbbbbbk..',
      '.kbbbbbbbbbgbk..',
      '.kkkkkkkkkkkkk..',
      '......kbk.......',
      '...kkkkkkkkk....',
      '...kgggggggk....',
      '...kkkkkkkkk....',
    ],
    users: [
      '................',
      '......kkk.......',
      '.....kbbbk......',
      '.....kbbbk.kkk..',
      '.....kbbbkkgggk.',
      '......kkk.kgggk.',
      '....kkpppkkgggk.',
      '...kpppppppkkk..',
      '..kpppppppppPPk.',
      '..kpppppppppPPPk',
      '..kpppppppppPPPk',
      '..kkkkkkkkkkkkkk',
    ],
    envelope: [
      'kkkkkkkkkkkkkkkk',
      'kwbbbbbbbbbbbbwk',
      'kbkbbbbbbbbbbkbk',
      'kbbkbbbbbbbbkbbk',
      'kbbbkbbbbbbkbbbk',
      'kbbbbkkbbkkbbbbk',
      'kbbbkbbkkbbkbbbk',
      'kbbkbbbbbbbbkbbk',
      'kbkbbbbbbbbbbkbk',
      'kgbbbbbbbbbbbbgk',
      'kkkkkkkkkkkkkkkk',
    ],
    bell: [
      '.......kk.......',
      '......kwbk......',
      '.....kwbbbk.....',
      '....kwbbbbbk....',
      '....kbbbbbbk....',
      '....kbbbbbbk....',
      '...kbbbbbbbbk...',
      '..kbbbbbbbbbbk..',
      '..kggggggggggk..',
      '..kkkkkkkkkkkk..',
      '......kppk......',
      '.......kk.......',
    ],
    gear: [
      '................',
      '......kkkk......',
      '..kk.kbbbbk.kk..',
      '.kbbkkbwbbkkbbk.',
      '..kbbbbbbbbbbk..',
      '...kbbkkkkbbk...',
      '.kkbbk....kbbkk.',
      'kbbbbk....kbbbbk',
      'kbbbbk....kbbbbk',
      '.kkbbk....kbbkk.',
      '...kbbkkkkbbk...',
      '..kbbbbbbbbbbk..',
      '.kbbkkbbbbkkbbk.',
      '..kk.kbbbbk.kk..',
      '......kkkk......',
      '................',
    ],
    key: [
      '...kkkk.........',
      '..kwbbbk........',
      '.kbbkkbbk.......',
      '.kbk..kbk.......',
      '.kbbkkbbk.......',
      '..kbbbbbkkkkkkk.',
      '...kkkkbbbbbbbbk',
      '......kkkkbkbkbk',
      '..........k.k.k.',
    ],
    stop: [
      '.....kkkkkk.....',
      '...kkppppppkk...',
      '..kppppppppppk..',
      '.kppwwppppwwppk.',
      '.kpppwwppwwpppk.',
      'kpppppwwwwpppppk',
      'kppppppwwppppppk',
      'kpppppwwwwpppppk',
      '.kpppwwppwwpppk.',
      '.kppwwppppwwppk.',
      '..kppppppppppk..',
      '...kkppppppkk...',
      '.....kkkkkk.....',
    ],
    folder: [
      '.kkkk...........',
      'kwbbbk..........',
      'kbbbbbkkkkkkkkk.',
      'kbbbbbbbbbbbbbbk',
      'kwwwwwwwwwwwwwbk',
      'kbbbbbbbbbbbbbbk',
      'kbbbbbbbbbbbbbbk',
      'kbbbbbbbbbbbbbbk',
      'kbbbbbbbbbbbbbbk',
      'kgggggggggggggk.',
      'kkkkkkkkkkkkkkk.',
    ],
    speaker: [
      '......k.....p...',
      '.....kk...p..p..',
      '....kbk.p..p..p.',
      'kkkkbbk..p..p.p.',
      'kbbbbbk..p..p..p',
      'kwbbbbk..p..p..p',
      'kbbbbbk..p..p..p',
      'kbbbbbk..p..p..p',
      'kkkkbbk..p..p.p.',
      '....kbk.p..p..p.',
      '.....kk...p..p..',
      '......k.....p...',
    ],
    speakeroff: [
      '......k.........',
      '.....kk.........',
      '....kbk.........',
      'kkkkbbk.........',
      'kbbbbbk.p...p...',
      'kwbbbbk..p.p....',
      'kbbbbbk...p.....',
      'kbbbbbk..p.p....',
      'kkkkbbk.p...p...',
      '....kbk.........',
      '.....kk.........',
      '......k.........',
    ],
  };

  function make(name, scale = 1) {
    const grid = ICONS[name];
    if (!grid) return document.createTextNode('');
    const h = grid.length;
    const w = Math.max(...grid.map(r => r.length));
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
    svg.setAttribute('width', w * scale);
    svg.setAttribute('height', h * scale);
    svg.setAttribute('shape-rendering', 'crispEdges');
    svg.setAttribute('aria-hidden', 'true');
    svg.classList.add('pix');
    grid.forEach((row, y) => {
      // merge horizontal runs of the same colour into one rect
      for (let x = 0; x < row.length; ) {
        const c = row[x];
        let n = 1;
        while (row[x + n] === c) n++;
        if (PALETTE[c]) {
          const r = document.createElementNS(NS, 'rect');
          r.setAttribute('x', x);
          r.setAttribute('y', y);
          r.setAttribute('width', n);
          r.setAttribute('height', 1);
          r.setAttribute('fill', PALETTE[c]);
          svg.append(r);
        }
        x += n;
      }
    });
    return svg;
  }

  function hydrate(root = document) {
    root.querySelectorAll('i.ico[data-icon]').forEach(el => {
      el.replaceChildren(make(el.dataset.icon, +el.dataset.scale || 1));
    });
  }

  window.WIcon = { make, hydrate };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => hydrate());
  else hydrate();
})();
