# TodoForge 1.4.0

Jupyter notebook'larında TODO'lar.

## Yeni

- **Jupyter notebook (`.ipynb`) desteği.** Kod ve markdown hücrelerindeki TODO'lar ağaçta `analiz.ipynb · hücre 3:2` olarak görünür, hücrede renklendirilir ve tıklayınca notebook doğru hücre ve satırda açılır. Her hücre kendi dilinin yorum sözdizimini kullanır (Python, R, Julia, SQL, C#, …); markdown hücrelerindeki checklist'ler de listelenir. Çıktılar, raw hücreler ve string'ler atlanır.
- Açılır kart, hızlı düzeltmeler, tamamlama, sonraki/önceki TODO ve ağaçtan yapılan düzenlemeler (ertele, son tarih, öncelik, sahip, sil, checklist işaretle) hücrelerde de çalışır. Açık notebook yazarken güncellenir.

## Bilinmesi gerekenler

- Notebook TODO'ları henüz Değişiklikler görünümünde, blame'de ve Problems panelinde yok: git notebook'u JSON satırları olarak görür.
- `todoforge.scanning.maxFileSizeKb` (varsayılan 1 MB, çıktılar dahil) sınırını aşan notebook'lar atlanır.
