# 게임 소품을 GLB로 재구성하기

`reconstruct_prop.py`는 게임 스프라이트나 사진 한 장에서 TripoSR로 메시를 추론한다. 투명 PNG는 알파 채널로 물체의 경계를 잡는다. 배경이 있는 사진은 rembg가 먼저 분리하며, 첫 실행 때 배경 제거 모델도 내려받는다. 출력 GLB에는 정점 색, 법선, 무광 재질이 들어 있다. 입력에 보이지 않는 뒷면은 모델이 추정하므로 카메라 방향을 돌려 결과를 확인한다.

## Windows 환경 준비

일반 CUTROOM 편집은 자체 Python 환경을 사용한다. 아래 명령은 3D 추론용 Python 3.10 가상환경, 공식 모델 코드, PyTorch CPU 및 메시 추출기를 프로젝트의 작업 폴더에 준비한다. Git과 CMake 3.24 이상, C++20을 지원하는 Visual Studio C++ 빌드 도구가 필요하다. Visual Studio의 x64 Developer PowerShell을 열고 프로젝트 루트로 이동해 실행한다. GPU를 사용하려면 해당 환경에 드라이버와 호환되는 CUDA용 PyTorch를 설치한다. [TripoSR 공식 설치 안내](https://github.com/VAST-AI-Research/TripoSR) · [torchmcubes 빌드 안내](https://github.com/tatsy/torchmcubes)

```powershell
py -3.10 -m venv .cutroom-work/triposr-env
$tsrPython = ".cutroom-work/triposr-env/Scripts/python.exe"
git clone https://github.com/VAST-AI-Research/TripoSR.git .cutroom-work/triposr-upstream
git -C .cutroom-work/triposr-upstream checkout 107cefdc244c39106fa830359024f6a2f1c78871
& $tsrPython -m pip install torch==2.6.0 --index-url https://download.pytorch.org/whl/cpu
& $tsrPython -m pip install "numpy<2" omegaconf==2.3.0 einops==0.7.0 transformers==4.35.0 trimesh==4.12.2 "rembg[cpu]==2.0.61" imageio "scikit-build-core>=1.0" pybind11
$env:CMAKE_PREFIX_PATH = (& $tsrPython -c "import torch; print(torch.utils.cmake_prefix_path)")
& $tsrPython -m pip install --no-build-isolation "git+https://github.com/tatsy/torchmcubes.git@a9ac95aa329957ba646e7bb057f825f5dfa77f38"
```

## 이미지 한 장으로 GLB 만들기

직접 준비한 소품 이미지를 `media/prop.png`에 넣고 실행한다. Blender에서는 **File → Import → glTF 2.0**에서 출력 파일을 열 수 있다.

```powershell
$tsrPython = ".cutroom-work/triposr-env/Scripts/python.exe"
& $tsrPython reconstruct_prop.py "media/prop.png" --out "output/props/prop.glb"
```

기본값은 사용 가능한 CUDA를 우선 선택하고 CPU도 지원한다. `--resolution`은 메시를 추출할 격자의 한 축 길이다. 기본값은 128이며, 값을 두 배로 올리면 밀도를 계산할 격자점은 여덟 배가 된다.

첫 실행에는 공식 체크포인트 약 1.68 GB와 DINO 이미지 인코더의 구성 파일을 내려받을 인터넷 연결이 필요하다. 체크포인트는 고정 리비전의 SHA-256과 대조한다. 이미 받은 `model.ckpt`와 `config.yaml`은 `--model-dir`로 지정할 수 있다. 코드와 모델의 라이선스는 MIT다. [공식 모델과 라이선스](https://huggingface.co/stabilityai/TripoSR/tree/5b521936b01fbe1890f6f9baed0254ab6351c04a)

실행 검증에는 Windows, Python 3.10.11, PyTorch 2.6.0 CPU, 투명 PNG와 `--resolution 144`를 사용했다. 생성된 GLB의 삼각형, 정점 색, 정점 법선과 무광 재질을 확인했다. CUDA 추론과 불투명 사진의 자동 배경 제거는 이 검증 범위에 포함되지 않았다.
