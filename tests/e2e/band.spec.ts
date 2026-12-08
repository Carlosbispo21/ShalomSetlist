import { test, expect } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';
import { mockBand, bandCode, bandKey } from './band-mock';

test('entra colando o convite inteiro, sem conta, e recebe as partituras', async ({ page }) => {
  const pdf = await PDFDocument.create(); pdf.addPage();
  const calls = await mockBand(page, { connected: false, pdf: Buffer.from(await pdf.save()) });
  calls.rows.push({ id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', title: 'Grandioso és Tu', group_name: 'Jovens', day: 'saturday', week: '2026-12-07', scope: 'festivity', bpm: 72, pages: 1, position: 0, filename: 'g.pdf', room_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', storage_path: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/festivity/cccccccc-cccc-4ccc-8ccc-cccccccccccc.pdf', added_by: 'Tablet' });
  await page.goto('/');
  await page.getByRole('button', { name: 'Entrar na banda', exact: true }).first().click();
  await expect(page.getByRole('button', { name: 'Tenho o código', exact: true })).toHaveClass(/active/);
  await page.getByLabel('Código da banda').fill('Banda Shalom\nCódigo da banda: K7QP-3MX9-2HDA\nAbra o Shalom');
  await expect(page.getByLabel('Código da banda')).toHaveValue('K7QP-3MX9-2HDA');
  await page.getByLabel('Nome deste aparelho').fill('Tablet do teclado');
  await page.locator('form').getByRole('button', { name: 'Entrar na banda', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const join = calls.rpc.find(call => call.name === 'band_join')!;
  expect(join.body).toMatchObject({ code: bandCode, device_name: 'Tablet do teclado' });
  await expect.poll(() => calls.downloads.length).toBe(1);
  expect(calls.headers.filter(Boolean).every(header => header === bandCode)).toBe(true);
  await page.getByRole('button', { name: 'Festividade', exact: true }).click();
  await page.getByRole('button', { name: /^Jovens/ }).click();
  await expect(page.getByRole('button', { name: /^Grandioso és Tu/ })).toBeVisible();
  expect(await page.evaluate(key => JSON.parse(localStorage.getItem(key)!).code, bandKey)).toBe(bandCode);
});

test('link de convite abre o formulário com o código preenchido', async ({ page }) => {
  await mockBand(page, { connected: false });
  await page.goto(`/#banda=${bandCode}`);
  await expect(page.getByLabel('Código da banda')).toHaveValue('K7QP-3MX9-2HDA');
  expect(await page.evaluate(() => location.hash)).toBe('');
});

test('código errado mostra a causa real e não conecta', async ({ page }) => {
  await mockBand(page, { connected: false });
  await page.goto('/');
  await page.getByRole('button', { name: 'Entrar na banda', exact: true }).first().click();
  await page.getByLabel('Código da banda').fill('AAAA-BBBB-CCCC');
  await page.locator('form').getByRole('button', { name: 'Entrar na banda', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Código não encontrado');
});

test('aparelho conectado não se desconecta quando o servidor recusa o código', async ({ page }) => {
  await mockBand(page, { codeRejected: true });
  await page.goto('/');
  await expect(page.getByRole('alert').filter({ hasText: 'O código desta banda foi trocado' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Enviar partituras', exact: true })).toBeVisible();
  expect(await page.evaluate(key => localStorage.getItem(key), bandKey)).not.toBeNull();
});

test('versões anteriores: aproveita a banda salva sem digitar o código de novo', async ({ page }) => {
  const calls = await mockBand(page, { connected: false });
  await page.addInitScript(() => localStorage.setItem('shalom-room:https://vzccxwihuhcjydyjrzym.supabase.co', JSON.stringify({ id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'Banda Shalom', code: 'K7QP3MX92HDA', ownerId: 'x', role: 'musician' })));
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Enviar partituras', exact: true })).toBeVisible();
  await expect.poll(() => calls.rpc.some(call => call.name === 'band_sync')).toBe(true);
});

test('todos excluem com confirmação, desfazem e veem aparelhos e lixeira', async ({ page }) => {
  const calls = await mockBand(page);
  calls.rows.push({ id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', title: 'Hino da lixeira', group_name: 'Jovens', day: 'saturday', week: null, scope: 'festivity', bpm: 80, pages: 1, position: 0, filename: 'h.pdf', room_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', storage_path: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/festivity/cccccccc-cccc-4ccc-8ccc-cccccccccccc.pdf' });
  await page.goto('/');
  await page.getByRole('button', { name: 'Festividade', exact: true }).click();
  await page.getByRole('button', { name: /^Jovens/ }).click();
  await page.getByRole('button', { name: 'Remover Hino da lixeira' }).click();
  await expect(page.getByRole('dialog')).toContainText('lixeira da banda por 7 dias');
  await page.getByRole('button', { name: 'Remover partitura', exact: true }).click();
  await expect(page.getByRole('button', { name: /^Hino da lixeira/ })).toHaveCount(0);
  expect(calls.trash).toHaveLength(1);
  await page.getByRole('button', { name: 'Desfazer', exact: true }).click();
  await expect(page.getByRole('button', { name: /^Hino da lixeira/ })).toBeVisible();
  expect(calls.trash).toHaveLength(0);
  await page.getByRole('button', { name: /^(Nossa banda|Banda)$/ }).click();
  await expect(page.getByText('Todos os aparelhos têm o mesmo acesso', { exact: false })).toBeVisible();
  await expect(page.getByText('Tablet do teclado')).toBeVisible();
  await expect(page.getByText('K7QP-3MX9-2HDA')).toBeVisible();
  await expect(page.getByText('A lixeira está vazia.')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Responsáveis', exact: true })).toHaveCount(0);
});
