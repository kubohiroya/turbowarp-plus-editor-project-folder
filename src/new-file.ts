export const newFileKinds = ['txt', 'md', 'json', 'yaml', 'js', 'ts', 'html', 'css', 'svg', 'png', 'wav', ''] as const;
/** The extension of a new file. An empty one leaves the whole name to the user. */
export type NewFileKind = typeof newFileKinds[number];

// The size of the Scratch stage, so a new picture can be used as a backdrop.
const width = 480, height = 360;

const text: Partial<Record<NewFileKind, string>> = {
    json: '{}\n',
    html: '<!doctype html>\n<html>\n<head>\n<meta charset="utf-8">\n<title></title>\n</head>\n<body>\n</body>\n</html>\n',
    svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">\n</svg>\n`
};

/** One second of silence: 16-bit mono PCM. */
function silentWav() {
    const rate = 44100;
    const view = new DataView(new ArrayBuffer(44 + rate * 2));
    const tag = (offset: number, value: string) => {
        for (let i = 0; i < 4; i++) view.setUint8(offset + i, value.charCodeAt(i));
    };
    tag(0, 'RIFF');
    view.setUint32(4, 36 + rate * 2, true);
    tag(8, 'WAVE');
    tag(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, rate, true);
    view.setUint32(28, rate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    tag(36, 'data');
    view.setUint32(40, rate * 2, true);
    return view.buffer;
}

export const newFileName = (name: string, kind: NewFileKind) =>
    kind && !name.toLowerCase().endsWith(`.${kind}`) ? `${name}.${kind}` : name;

/** An empty file that the programs for its kind can open. */
export async function newFile(document: Document, name: string, kind: NewFileKind): Promise<File> {
    let content: BlobPart = text[kind] ?? '';
    if (kind === 'wav') content = silentWav();
    if (kind === 'png') {
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        content = await new Promise<Blob>((resolve, reject) => canvas.toBlob(blob =>
            blob ? resolve(blob) : reject(new Error('The picture could not be created.')), 'image/png'));
    }
    return new File([content], name);
}
