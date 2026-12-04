# Volume test

A local page for comparing each provider's own volume control with the
station's mute button and slider. Not part of the site or the API image.

YouTube won't play from `file://`, so serve the folder:

    python -m http.server 8796 --bind 127.0.0.1 --directory dev/volume-test

and open http://127.0.0.1:8796/.
