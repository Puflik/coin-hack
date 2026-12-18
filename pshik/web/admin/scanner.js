function scanStudent(title, onScan) {
  const dialog = document.createElement('dialog');
  dialog.setAttribute('aria-label', title);
  dialog.innerHTML = `<h3></h3>
    <div data-input>
      <video muted playsinline hidden></video>
      <label>Выбрать изображение QR<input type="file" accept="image/*"></label>
    </div>
    <p role="status">Наведите камеру на QR-код студента</p>
    <div data-result></div>
    <form method="dialog"><button>Закрыть</button></form>`;
  dialog.querySelector('h3').textContent = title;
  document.body.append(dialog);
  dialog.showModal();
  const video = dialog.querySelector('video');
  const label = dialog.querySelector('[role=status]');
  const file = dialog.querySelector('input');
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d', { willReadFrequently: true });
  let timer;
  let busy = false;

  function stop() {
    clearTimeout(timer);
    video.srcObject?.getTracks().forEach((track) => track.stop());
    video.srcObject = null;
    video.hidden = true;
  }
  dialog.onclose = () => {
    stop();
    dialog.remove();
  };

  function decode(source, width, height) {
    const scale = Math.min(1, 1200 / Math.max(width, height));
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    context.drawImage(source, 0, 0, canvas.width, canvas.height);
    const frame = context.getImageData(0, 0, canvas.width, canvas.height);
    return jsQR(frame.data, frame.width, frame.height)?.data;
  }

  async function submit(token) {
    if (!dialog.open || busy) return;
    busy = true;
    stop();
    dialog.querySelector('[data-input]').hidden = true;
    label.textContent = 'Проверяем код…';
    try {
      await onScan(token, dialog, label);
    } catch (error) {
      label.textContent = error.message;
      const retry = document.createElement('button');
      retry.textContent = 'Сканировать снова';
      retry.onclick = () => {
        dialog.close();
        scanStudent(title, onScan);
      };
      dialog.querySelector('[data-result]').replaceChildren(retry);
    }
  }

  file.onchange = async () => {
    const image = file.files[0];
    if (!image) return;
    file.value = '';
    try {
      const bitmap = await createImageBitmap(image);
      const token = decode(bitmap, bitmap.width, bitmap.height);
      bitmap.close();
      if (token) await submit(token);
      else label.textContent = 'QR не найден. Выберите более чёткое изображение.';
    } catch {
      label.textContent = 'Не удалось прочитать изображение';
    }
  };

  function readFrame() {
    if (!dialog.open || busy) return;
    if (video.readyState >= 2 && video.videoWidth) {
      const token = decode(video, video.videoWidth, video.videoHeight);
      if (token) return submit(token);
    }
    timer = setTimeout(readFrame, 250);
  }

  async function start() {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
      if (!dialog.open || busy) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      video.srcObject = stream;
      video.hidden = false;
      await video.play();
      readFrame();
    } catch {
      stop();
      if (!busy) label.textContent = 'Камера недоступна. Разрешите доступ к ней или выберите снимок QR.';
    }
  }
  start();
}
