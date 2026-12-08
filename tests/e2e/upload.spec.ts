import { test, expect } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';
import type { Page } from '@playwright/test';
import { mockBand, roomId, bandCode, type BandOptions } from './band-mock';

async function connectMockBand(page: Page, options: BandOptions = {}) {
  const calls = await mockBand(page, options);
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Enviar partituras', exact: true })).toBeVisible();
  return calls;
}
const onePage = async () => { const pdf = await PDFDocument.create(); pdf.addPage(); return Buffer.from(await pdf.save()); };

test('envia o PDF por bytes com o código da banda e sem login', async ({ page }) => {
  const calls = await connectMockBand(page);
  const bytes = await onePage();
  await page.getByRole('button', { name: 'Enviar partituras', exact: true }).click();
  await page.getByLabel('Selecionar PDFs').setInputFiles({ name: 'Hino de teste.pdf', mimeType: 'application/pdf', buffer: bytes });
  await page.getByRole('button', { name: 'Enviar para a banda' }).click();
  await expect(page.getByRole('button', { name: /^Hino de teste/ })).toBeVisible();
  expect(calls.uploads[0].type).toBe('application/pdf');
  expect(calls.uploads[0].band).toBe(bandCode);
  expect(calls.uploads[0].body?.equals(bytes)).toBe(true);
  expect(calls.rows).toHaveLength(1);
  expect(calls.rpc.find(call => call.name === 'band_add_score')?.body.code).toBe(bandCode);
  // Nenhum pedido de login, sessão anônima ou renovação de token.
  expect(await page.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith('sb-')))).toEqual([]);
});

test('identifica falha de rede no envio e não cadastra hino sem PDF', async ({ page }) => {
  const calls = await connectMockBand(page, { failUpload: true });
  await page.getByRole('button', { name: 'Enviar partituras', exact: true }).click();
  await page.getByLabel('Selecionar PDFs').setInputFiles({ name: 'Falha.pdf', mimeType: 'application/pdf', buffer: await onePage() });
  await page.getByRole('button', { name: 'Enviar para a banda' }).click();
  await expect(page.getByRole('alert')).toContainText('Falha de conexão durante envio do PDF');
  expect(calls.rows).toHaveLength(0);
  await expect(page.getByRole('button', { name: 'Enviar para a banda' })).toBeEnabled();
});

test('repete o cadastro quando a resposta se perdeu, sem duplicar nem apagar o PDF', async ({ page }) => {
  const calls = await connectMockBand(page, { loseFirstRegistration: true });
  await page.getByRole('button', { name: 'Enviar partituras', exact: true }).click();
  await page.getByLabel('Selecionar PDFs').setInputFiles({ name: 'Resposta perdida.pdf', mimeType: 'application/pdf', buffer: await onePage() });
  await page.getByRole('button', { name: 'Enviar para a banda' }).click();
  await expect(page.getByRole('button', { name: /^Resposta perdida/ })).toBeVisible();
  expect(calls.rows).toHaveLength(1);
  expect(calls.rpc.filter(call => call.name === 'band_add_score')).toHaveLength(2);
  expect(calls.removals).toBe(0);
});

test('envia festividade para a pasta permanente com semana nula', async ({ page }) => {
  const calls = await connectMockBand(page);
  await page.getByRole('button', { name: 'Festividade', exact: true }).click();
  await page.getByRole('button', { name: /^Crianças/ }).click();
  await page.getByRole('button', { name: 'Enviar partituras', exact: true }).click();
  await page.getByLabel('Selecionar PDFs').setInputFiles({ name: 'Festividade infantil.pdf', mimeType: 'application/pdf', buffer: await onePage() });
  await page.getByRole('button', { name: 'Enviar para a banda' }).click();
  await expect(page.getByRole('button', { name: /^Festividade infantil/ })).toBeVisible();
  expect(calls.rows).toHaveLength(1);
  expect(calls.rows[0]).toMatchObject({ scope: 'festivity', week: null, group_name: 'Crianças' });
  expect(calls.uploads[0].path).toMatch(new RegExp(`^${roomId}/festivity/[^/]+\\.pdf$`));
});

test('compartilha convite com código legível e link que preenche o código', async ({ page }) => {
  await page.addInitScript(() => {
    const win = window as typeof window & { invite?: ShareData };
    Object.defineProperty(navigator, 'share', { value: async (data: ShareData) => { win.invite = data; }, configurable: true });
  });
  await connectMockBand(page);
  await page.getByRole('button', { name: /^(Nossa banda|Banda)$/ }).click();
  await page.getByRole('button', { name: 'Compartilhar banda', exact: true }).click();
  const data = await page.evaluate(() => (window as unknown as { invite?: ShareData }).invite);
  expect(data?.text).toContain('K7QP-3MX9-2HDA');
  expect(data?.url).toMatch(/^https:\/\/.+#banda=K7QP3MX92HDA$/);
});
