<?php
// books.php version 0.3 by 20-Sep-26
// /books          – list of books
// /books/<slug>   – book viewer with page flipping (js/flipbook.js)
//
// data/books.txt     – blocks: date, title, description, slug, and an optional
//                      line of options separated by spaces:
//                        no-download – the viewer shows no "download PDF" button
// data/books/<slug>.pdf  – the book itself
// images/books/<slug>.jpg – cover (optional; without it <slug>.auto.jpg is made
//                           from the first page of the PDF, see makeCover())
// sounds/page-flip.mp3   – page turn sound (optional; without it a rustle is generated)

require_once __DIR__ . '/functions.php';

// books whose PDF has not been uploaded yet are not shown
$books = array_filter(readBlocks('data/books.txt'), function ($item) {
    return !empty($item[3]) && file_exists(__DIR__ . "/data/books/{$item[3]}.pdf");
});

// parse URL: /books/almanah-2025
$uri = trim(parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH), '/');
$parts = explode('/', $uri);
$slug = strtolower($parts[1] ?? '');

$book = null;
if ($slug !== '') {
    foreach ($books as $item) {
        if (($item[3] ?? '') === $slug) {
            $book = $item;
            break;
        }
    }
}

$book_pdf = $book ? "/data/books/{$slug}.pdf" : null;
$book_options = $book ? preg_split('/\s+/', $book[4] ?? '', -1, PREG_SPLIT_NO_EMPTY) : [];
$can_download = !in_array('no-download', $book_options, true);
$flip_sound = file_exists(__DIR__ . '/sounds/page-flip.mp3') ? '/sounds/page-flip.mp3' : '';
$not_found = $slug !== '' && !$book;
if ($not_found) {
    http_response_code(404);
}

// cover: images/books/<slug>.jpg if it was put there by hand, otherwise
// images/books/<slug>.auto.jpg made from the first page of the PDF (once, and
// again when the PDF is replaced); null when it cannot be made
function bookCover(string $slug): ?string {
    $cover = "/images/books/{$slug}.jpg";
    if (file_exists(__DIR__ . $cover)) {
        return $cover;
    }
    $auto = "/images/books/{$slug}.auto.jpg";
    $pdf = __DIR__ . "/data/books/{$slug}.pdf";
    if (file_exists(__DIR__ . $auto) && filemtime(__DIR__ . $auto) >= filemtime($pdf)) {
        return $auto;
    }
    return makeCover($pdf, __DIR__ . $auto) ? $auto : null;
}

// renders page 1 of the PDF to a JPEG of at most 1200 px: Imagick, as in
// getThumbnail() (needs Ghostscript and PDF allowed in ImageMagick's policy.xml),
// or, failing that, pdftoppm (package poppler-utils)
function makeCover(string $pdf, string $jpg): bool {
    $dir = dirname($jpg);
    if (!is_dir($dir) && !@mkdir($dir, 0755, true)) {
        error_log("books.php: cannot create folder $dir: " . (error_get_last()['message'] ?? ''));
        return false;
    }
    if (!is_writable($dir)) {
        error_log("books.php: folder $dir is not writable");
        return false;
    }
    $tmp = $jpg . '.' . getmypid() . '.tmp';
    $ok = false;

    if (class_exists('Imagick')) {
        try {
            $im = new Imagick();
            $im->setResolution(150, 150);
            $im->readImage($pdf . '[0]');
            $im->setImageBackgroundColor('white');
            $im = $im->mergeImageLayers(Imagick::LAYERMETHOD_FLATTEN);
            $im->thumbnailImage(1200, 1200, true);
            $im->setImageFormat('jpeg');
            $im->setImageCompressionQuality(85);
            // the prefix sets the format: the .tmp extension would not
            $ok = $im->writeImage('jpeg:' . $tmp);
            $im->destroy();
        } catch (Throwable $e) {
            error_log("books.php: Imagick cover for $pdf: " . $e->getMessage());
        }
    }
    $disabled = array_map('trim', explode(',', (string) ini_get('disable_functions')));
    if (!$ok && function_exists('exec') && !in_array('exec', $disabled, true)) {
        exec('command -v pdftoppm', $out, $code);
        if ($code === 0) {
            // pdftoppm adds .jpg to the given name itself
            exec('pdftoppm -f 1 -l 1 -singlefile -jpeg -jpegopt quality=85 -scale-to 1200 '
                . escapeshellarg($pdf) . ' ' . escapeshellarg($tmp) . ' 2>&1', $out, $code);
            $ok = $code === 0 && rename($tmp . '.jpg', $tmp);
            if (!$ok) {
                error_log("books.php: pdftoppm cover for $pdf: " . implode(' ', $out));
            }
        }
    }
    // rename: a half-written file is never served
    if ($ok && @rename($tmp, $jpg)) {
        return true;
    }
    if ($ok) {
        error_log("books.php: cannot rename $tmp to $jpg");
    }
    @unlink($tmp);
    @unlink($tmp . '.jpg');
    return false;
}

// title & description
$title = 'Книги – Пражские витражи';
$description = 'Альманахи и книги сообщества Пражские витражи для чтения онлайн.';
$og_image = '/images/logo.jpg';
$og_url = 'https://vitrazeart.cz/books/';
if ($book) {
    $title = htmlspecialchars($book[1] ?? '') . ' – Пражские витражи';
    $description = htmlspecialchars($book[2] ?? '');
    $og_image = bookCover($slug) ?? $og_image;
    $og_url .= $slug;
}
// messengers (Telegram etc.) need an absolute URL; with the size known
// and summary_large_image they show the cover as a large picture
$og_size = @getimagesize(__DIR__ . $og_image) ?: [0, 0];
$og_image = 'https://vitrazeart.cz' . $og_image;
?>
<!DOCTYPE html>
<html lang="ru">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="description" content="<?= $description ?>">
  <title><?= $title ?></title>
  <!-- Open Graph meta tags -->
  <meta property="og:title" content="<?= $title ?>">
  <meta property="og:description" content="<?= $description ?>">
  <meta property="og:image" content="<?= htmlspecialchars($og_image) ?>">
<?php if ($og_size[0]): ?>
  <meta property="og:image:width" content="<?= $og_size[0] ?>">
  <meta property="og:image:height" content="<?= $og_size[1] ?>">
<?php endif; ?>
  <meta name="twitter:card" content="<?= $book ? 'summary_large_image' : 'summary' ?>">
  <meta property="og:url" content="<?= htmlspecialchars($og_url) ?>">
  <meta property="og:type" content="<?= $book ? 'book' : 'website' ?>">
  <link href="/css/bootstrap.min.css" rel="stylesheet">
  <link href="/css/style.css" rel="stylesheet">
  <link href="/css/flipbook.css" rel="stylesheet">
  <link rel="stylesheet" href="/css/bootstrap-icons.min.css">
  <link rel="icon" href="/images/favicon.ico" type="image/x-icon">
</head>
<?php if ($book): ?>
<body class="fb-body">

  <!-- Viewer: the whole screen, without the site header and footer -->
  <section class="fb-viewer" data-pdf="<?= htmlspecialchars($book_pdf) ?>"<?= $flip_sound ? ' data-flip-sound="' . $flip_sound . '"' : '' ?>>
    <div class="fb-title-card">
      <h1><?= htmlspecialchars($book[1] ?? '') ?></h1>
    </div>

    <div class="fb-tools">
      <button type="button" class="fb-btn-thumbs" title="Все страницы" hidden><i class="bi bi-grid"></i></button>
      <button type="button" class="fb-btn-zoom" title="Увеличить" hidden><i class="bi bi-zoom-in"></i></button>
      <button type="button" class="fb-btn-fullscreen" title="Полный экран"><i class="bi bi-fullscreen"></i></button>
      <button type="button" class="fb-btn-sound" title="Звук листания"><i class="bi bi-volume-up"></i></button>
<?php if ($can_download): ?>
      <a href="<?= htmlspecialchars($book_pdf) ?>" download title="Скачать PDF"><i class="bi bi-download"></i></a>
<?php endif; ?>
    </div>

    <div class="fb-stage">
      <div class="fb-book"></div>
      <div class="fb-status">Загрузка…</div>
    </div>

    <button type="button" class="fb-arrow fb-prev" title="Назад (←)" hidden>
      <svg viewBox="0 0 32 32" aria-hidden="true"><path d="M11 9 4.5 15.5 11 22M4.5 15.5H19c4.7 0 8 3 8 7.5"/></svg>
    </button>
    <button type="button" class="fb-arrow fb-next" title="Вперёд (→)" hidden>
      <svg viewBox="0 0 32 32" aria-hidden="true"><path d="M11 9 4.5 15.5 11 22M4.5 15.5H19c4.7 0 8 3 8 7.5"/></svg>
    </button>

    <div class="fb-bottom">
      <div class="fb-brand">
        <a href="/" title="На главную страницу сайта">
          <img src="/images/logo.png" alt="Пражские витражи">
          <span class="fb-brand-name">пражские<br>витражи</span>
        </a>
        <a href="/books/" class="fb-brand-books" title="Все книги">все книги</a>
      </div>
      <div class="fb-slider" hidden>
        <div class="fb-range-wrap">
          <input type="range" class="fb-range" min="1" value="1" aria-label="Страница">
          <span class="fb-range-bubble"></span>
        </div>
        <span class="fb-page-label"></span>
      </div>
    </div>
  </section>

  <script src="/lib/page-flip/page-flip.browser.js"></script>
  <script type="module" src="/js/flipbook.js"></script>
</body>
<?php else: ?>
<body class="bg-light">

  <?php include 'header.html'; ?>

  <main class="container-fluid px-4 px-lg-5 my-4 my-lg-5">

<?php if ($not_found): ?>
    <div class="card border-0 shadow-sm mb-5">
      <div class="card-body p-4 p-lg-5">
        <h1 class="h3 fw-bold mb-2">ошибочка 404</h1>
        <p class="lead text-muted mb-0">что вы тут ищете? нету такой книги…</p>
      </div>
    </div>
<?php endif; ?>

<?php if (!empty($books)): ?>
    <h2 class="h3 mb-4 pb-2 border-bottom">книги</h2>

    <div class="row row-cols-2 row-cols-md-3 row-cols-lg-4 row-cols-xl-5 g-4">
      <?php foreach ($books as $item):
          $date        = $item[0] ?? '';
          $item_title  = $item[1] ?? 'Без названия';
          $item_desc   = $item[2] ?? '';
          $item_slug   = $item[3] ?? '';
          $cover       = bookCover($item_slug);
      ?>
        <div class="col">
          <a href="/books/<?= htmlspecialchars(urlencode($item_slug)) ?>" class="card h-100 border-0 shadow-sm text-decoration-none text-body book-card">
            <?php if ($cover): ?>
              <img src="<?= htmlspecialchars($cover) ?>" class="book-cover" alt="<?= htmlspecialchars($item_title) ?>" loading="lazy">
            <?php else: ?>
              <canvas class="book-cover" data-pdf="/data/books/<?= htmlspecialchars($item_slug) ?>.pdf"></canvas>
            <?php endif; ?>
            <div class="card-body p-3">
              <small class="text-muted"><?= formatDateRu($date) ?></small>
              <h5 class="h6 mt-1 mb-1"><?= htmlspecialchars($item_title) ?></h5>
              <p class="mb-0 text-muted small"><?= htmlspecialchars($item_desc) ?></p>
            </div>
          </a>
        </div>
      <?php endforeach; ?>
    </div>
<?php endif; ?>

  </main>

  <?php include 'footer.html'; ?>
  <?php include 'cookie-modal.html'; ?>

  <script src="/js/bootstrap.bundle.min.js"></script>
  <script type="module" src="/js/flipbook.js"></script>
</body>
<?php endif; ?>
</html>
