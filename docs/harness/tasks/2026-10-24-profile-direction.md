# 극단 좌우 회전의 보정 방향 안정화

- 상태: completed — 재현한 코드 결함 수정·자동 검수 완료, 실물 증상 재확인 대기
- 시작일 / 마지막 갱신일: 2026-10-24, UTC
- 요청: 좌우 큰 회전, 특히 오른쪽 극단에서 코 정렬·추적 싱크 재발을 분석하고 최소 수정·검증. 사용자 위임의 음성 승인 근거에 따라 가역적 수정 수행.
- 루트: `/Users/kds_mac/PhpstormProjects/nose_view_simulation`, main `7e977c6`. 기존 미커밋 변경 전체 보존. 작업 시작 diff와 변경 대상 원본을 `qa/profile-direction-2026-10-24/`에 보존.

## 목표와 범위

코/자세가 유효한 현재 프레임에서 볼 외곽 추정 흔들림 때문에 측면 돌출 방향과 가려진 쪽이 뒤집히지 않게 한다. geometry 방향 판정과 단위/GPU 회귀, 소유 문서만 수정한다. 추적 모델/confidence/설정/연속성/상담 gate를 바꾸지 않는다. 실제 카메라, 사용 중인 Chrome, 블로그 초안, 배포·원격 push는 사용하지 않는다.

## 확인한 맥락과 원인

AGENTS 및 workflow/architecture/quality/status, 이전 측면 안정성·연속성 기록, geometry 전체 호출부·Pipeline·Worker·Viewport를 확인했다. 저장소 내부 .agents/skills는 없다. README로 해당 프로젝트를 유일하게 식별했으므로 memories는 읽지 않았다.

`evaluateFilter`는 현재 자세 행렬에서 yaw를 구해 유효성을 판정하면서도, `profile.turn` 부호는 코끝과 두 볼 외곽(234/454) 중심의 상대 위치로 다시 추정한다. 측면에서 볼 외곽 검사는 완화되어 있으며 가려진 볼의 유한 추정이 이동하면 코/행렬/영역이 그대로인데도 turn이 반전한다. 그 값은 GPU projection 및 noseRegions의 보이는 쪽 선택으로 전달된다. 기존 검사는 정상 외곽·각도 경계만 검사했다.

이는 합성으로 재현한 코드 결함이다. 실제 사용자 영상 없이 이번 실물 증상의 유일한 원인이라고 단정하지 않는다. 실물 모델 검출 자체가 끊기는 이전 한계도 남는다. INV-01/03/04/05/09/10 유지.

## 설계와 실행 순서

1. 코/행렬은 고정하고 볼 외곽만 변화시킨 좌우 회귀를 추가, 변경 전 실패 확인.
2. 동일 현재 프레임의 검증된 yaw 부호로 turn을 결정하는 최소 수정. 코 중심/폭/축/깊이와 원본 프레임은 그대로.
3. 관련 단위 → 전체 단위 → 타입 포함 build → GPU 경계 → 실제 모델 포함 Electron E2E. 독립 user-data-dir와 가상 장치를 사용하고 Chrome을 조작하지 않는다.
4. diff/기존 변경 보존/문서 일치와 검증 근거를 확인. 실물은 미실행으로 기록.

## 재현과 검증

- 변경 전 단위 RED: 새 좌우2개 실패/기존12개 통과. 코 중심·폭·축이 같은데 turn만 −1↔+1로 반전(`unit-red-both.log`).
- 변경 전 실제 GPU RED: 기존 정상 회전2항목 통과 후 새 볼 흔들림 검사가 −90.1°/거울 off에서 픽셀 불일치로 실패(`gpu-red.log`).
- 관련 단위: `npm test -- tests/profile-filter.test.ts tests/geometry.test.ts tests/region-controls.test.ts` 종료0,293개/3파일.
- 전체 단위: `npm test` 종료0,346개/11파일(`unit-final.log`). 새 좌우2개는 두 합성 기하에서 ±75/89.9/90/90.1/95°와 볼2점·추정 위치5개의 총200조합을 검사한다. 기존95~100° 감쇠/100° 차단 회귀도 통과.
- `npm run build` 종료0. 로컬 모델 SHA, TypeScript strict, Worker/renderer 통과(`build-final.log`). 기존 Vite500kB chunk 경고는 남는다.
- `npm run test:e2e` 종료0,78항목/11스크립트(`integration-final.log`). 기존 실제 모델+합성 가상 영상과 알려진3D좌표+실제 GPU 시험을 구분한다. 새 GPU 회귀는 ±89.9/90/90.1° × 거울 on/off의12조건에서 볼 외곽만 변해도 RGBA 픽셀 완전 동일을 확인했다. 상담/저장 차단과 측면 돌출 방향, 세부 영역, 짧은 손실 후 복구도 통과.
- 보고서11개의 passed·현재 source hash·새 빌드 이후 시각·`electron .` 개발 대상을 대조해 보존했다. [검증 메타데이터](../../../qa/profile-direction-2026-10-24/verification.json).
- 환경: macOS arm64, Node22.12.0/npm10.9.0. 검증 소스 SHA `e1a26c517bd72854b5ca84c1b61c60102221b9b1ef2d3aa7c4b31e99004b295e`. 실행 시각07:26~07:29 UTC.

## 리뷰와 보존 확인

실제 제품 변경은 geometry의 방향 부호 한 곳이다(볼중심/방향 계산2줄 제거, 주석2줄과 yaw부호 사용). yaw는 유한한 현재 행렬에서 계산하고 profile 분기는 abs(yaw)>20°에서만 실행되므로0방향을 만들지 않는다. 같은 profile이 CPU 참조/GPU·가려진 부위 선택으로 전달된다. 축/중심/폭·품질 gate·프레임 수명·shader·카메라/저장 흐름은 이번에 변경하지 않았다. 거울 변환은 기존처럼 렌더링 단계에만 있다.

시작 diff와 현재 diff를 파일별 비교하여 이번 소유 파일 밖의 AGENTS/README/App/Pipeline/geometry.test/pipeline.test/region-controls.test 기존 변경이 바이트 단위로 동일함을 확인했다. 소유 파일의 변경도 시작 스냅샷과 별도 diff로 검토했다. Git index/commit/원격은 변경하지 않았다. `git diff --check` 통과. 별도 서브에이전트는 사용하지 않았다.

부가 관측 `ps -axo pid,comm`의 로컬 프로세스 목록 조회는 샌드박스에서 `operation not permitted`로 거절됐다. 재시도하지 않았다. Chrome을 조회·조작하거나 기존 앱을 종료하지 않았고, 독립 user-data-dir Electron 검사는 이 조회에 의존하지 않아 수정/검증 차단은 없다.

## 인수인계와 한계

변경 파일: `src/core/geometry.ts`, `tests/profile-filter.test.ts`, `tests/profile-filter.mjs`, `docs/harness/architecture.md`, `docs/harness/quality.md`, `docs/harness/status.md`, 이 작업 기록. QA 원본/RED/GREEN 로그·보고서는 `qa/profile-direction-2026-10-24/`(로컬 전용)에 보존했다. 이번 변경만의 패치는 같은 폴더 `own-changes.patch`에 있다.

실제 카메라·사용자 얼굴 촬영/저장, 사용 중인 다른 브라우저 작업 조작, 패키징/배포/원격 push는 하지 않았다. 새 dist는 현재 개발 소스 빌드이며 이미 실행 중인 앱 프로세스의 코드를 교체한 것은 아니다. 수정판 사용은 개발 앱 재실행이 필요하고 기존 out/ZIP을 이번 수정판으로 보지 않는다.

합성에서 재현한 방향 반전은 해결했으나 실물 증상의 유일한 원인이 이 경로인지, 실제 얼굴에서 체감 정렬·추적 싱크가 해결됐는지는 확인하지 못했다. 모델의 완전 측면 지속 검출·가림/속도/장시간은 미검증이다. 실물 검증은 촬영 대상 동의·데이터 사용 범위를 확인한 뒤 같은 앱에서 정면→좌우 완전 측면과 당시 안내 상태를 관찰해야 한다. 얼굴 영상/랜드마크 자동 저장은 계속 하지 않는다. 카메라 사용 승인은 이번 작업에서 새로 요청/취득하지 않았다.

새 패키지/전체 verify/npm audit는 실행하지 않았다. 변경 유형의 필수 개발 단위/빌드/Electron 검사는 모두 통과했지만 기존 audit4건(K-10) 해결이나 전체 verify·상용 배포 준비 완료를 주장하지 않는다.

완료일:2026-10-24(코드·자동 검수). 남은 사용자 확인: 수정된 개발 앱에서 동의 후 실제 오른쪽 극단 회전 체감 재시험.
