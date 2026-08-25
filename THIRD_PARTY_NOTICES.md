# Third-party notices

## MediaPipe Tasks Vision

The app bundles `@mediapipe/tasks-vision`, distributed under the Apache License 2.0.

- Project: https://github.com/google-ai-edge/mediapipe
- License: https://www.apache.org/licenses/LICENSE-2.0

## MediaPipe BlazeFace short-range model

The bundled `blaze_face_short_range.tflite` compatibility model is provided by
Google under the Apache License 2.0. Its SHA-256 checksum is:

`b4578f35940bf5a1a655214a1cce5cab13eba73c1297cd78e1a04c2380b0152f`

- Model card: https://storage.googleapis.com/mediapipe-assets/MediaPipe%20BlazeFace%20Model%20Card%20(Short%20Range).pdf
- Model source: https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/latest/blaze_face_short_range.tflite

## MediaPipe Face Landmarker model bundle

The primary `face_landmarker.task` bundle is the official Google MediaPipe
float16 Face Landmarker model. It contains face detection, FaceMesh-V2, and
blendshape models; the app disables blendshape output and uses only the 478
landmarks. Its SHA-256 checksum is:

`64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff`

- Model documentation: https://developers.google.com/edge/mediapipe/solutions/vision/face_landmarker
- Model source: https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task
