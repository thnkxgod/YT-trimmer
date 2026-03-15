# YT Trim Studio

A local YouTube trimmer with a browser UI. Paste a YouTube link, preview the video, choose start and end points, then export either:

- an `MP4` video clip
- an `MP3` audio cut

## Requirements

- Python 3.10+
- `ffmpeg` available on your `PATH`

`yt-dlp` is already vendored into this project under `vendor/`, so the app can run without an extra install step.

## Run

```powershell
python app.py
```

Then open `http://127.0.0.1:8000`.

## Notes

- Only single public YouTube videos are supported.
- The app downloads the source video locally, trims it with `ffmpeg`, and serves the result back as a download.
- Some private, age-restricted, or region-locked videos may still fail without browser cookies.
