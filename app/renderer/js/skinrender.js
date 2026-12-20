// 皮肤贴图渲染：从 64x64 / 64x32 皮肤 PNG 中裁出正视图
export function loadImage(dataUrl) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('皮肤图片加载失败'));
    img.src = dataUrl;
  });
}

const FACE = {
  head: [8, 8, 8, 8],
  hat: [40, 8, 8, 8],
  body: [20, 20, 8, 12],
  jacket: [20, 36, 8, 12],
  armRight: [44, 20, 4, 12],
  armLeft: [36, 52, 4, 12],
  legRight: [4, 20, 4, 12],
  legLeft: [20, 52, 4, 12],
};

const DEFAULT_HEAD = [
  'HHHHHHHH',
  'HHHHHHHH',
  'SSSSSSSS',
  'SWBSSBWS',
  'SSSSSSSS',
  'SSTMMTSS',
  'SSSSSSSS',
  'SSSSSSSS',
];

const HEAD_COLORS = {
  H: '#33251a',
  S: '#b98a63',
  W: '#f2f2f2',
  B: '#4b5f92',
  T: '#8f6242',
  M: '#6d4a34',
};

export function drawDefaultHead(canvas, scale = 8) {
  const ctx = canvas.getContext('2d');
  canvas.width = 8 * scale;
  canvas.height = 8 * scale;
  ctx.imageSmoothingEnabled = false;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  DEFAULT_HEAD.forEach((row, y) => {
    row.split('').forEach((key, x) => {
      ctx.fillStyle = HEAD_COLORS[key] || HEAD_COLORS.S;
      ctx.fillRect(x * scale, y * scale, scale, scale);
    });
  });
}

export function drawHead(canvas, img, scale = 8) {
  const ctx = canvas.getContext('2d');
  canvas.width = 8 * scale;
  canvas.height = 8 * scale;
  ctx.imageSmoothingEnabled = false;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, ...FACE.head, 0, 0, 8 * scale, 8 * scale);
  if (img.height >= 64) {
    ctx.globalAlpha = 0.9;
    ctx.drawImage(img, ...FACE.hat, 0, 0, 8 * scale, 8 * scale);
    ctx.globalAlpha = 1;
  }
}

export function drawBody(canvas, img, scale = 7) {
  const ctx = canvas.getContext('2d');
  const unit = scale;
  canvas.width = 16 * unit;
  canvas.height = 32 * unit;
  ctx.imageSmoothingEnabled = false;
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  const part = (src, x, y, w, h) => {
    if (src[1] + src[3] > img.height) return;
    ctx.drawImage(img, src[0], src[1], src[2], src[3], x * unit, y * unit, w * unit, h * unit);
  };

  part(FACE.head, 4, 0, 8, 8);
  if (img.height >= 64) {
    ctx.globalAlpha = 0.88;
    part(FACE.hat, 4, 0, 8, 8);
    ctx.globalAlpha = 1;
  }
  part(FACE.body, 4, 8, 8, 12);
  if (img.height >= 64) {
    ctx.globalAlpha = 0.85;
    part(FACE.jacket, 4, 8, 8, 12);
    ctx.globalAlpha = 1;
  }
  part(FACE.armRight, 0, 8, 4, 12);
  part(FACE.armLeft, 12, 8, 4, 12);
  part(FACE.legRight, 4, 20, 4, 12);
  part(FACE.legLeft, 8, 20, 4, 12);
}
