#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"

# Local settings are untracked; see local.env.example.
if [ -f local.env ]; then
  set -a
  # shellcheck disable=SC1091
  . ./local.env
  set +a
fi

MC_SERVER_DIR=${MC_SERVER_DIR:?'set MC_SERVER_DIR in local.env or the environment'}
LIBS_DIR=${LIBS_DIR:-$MC_SERVER_DIR/libraries}
MODS_DIR=${MODS_DIR:-$MC_SERVER_DIR/mods}
BLUEMAP_JAR=${BLUEMAP_JAR:-$MODS_DIR/bluemap-5.7-neoforge.jar}
SABLE_JAR=${SABLE_JAR:-$MODS_DIR/sable-neoforge-1.21.1-2.0.6.jar}
ECJ_JAR=${ECJ_JAR:?'set ECJ_JAR in local.env or the environment'}

rm -rf build/classes build/jar
mkdir -p build/classes build/jar deps
# BlueMap embeds flow-math / bluenbt; Sable embeds sable-companion.
unzip -oq "$BLUEMAP_JAR" 'META-INF/jarjar/bluenbt-3.3.0.jar' 'META-INF/jarjar/flow-math-1.0.4-SNAPSHOT.jar' -d build/deps-blumap
cp build/deps-blumap/META-INF/jarjar/*.jar deps/ 2>/dev/null || true
unzip -oq "$SABLE_JAR" 'META-INF/jarjar/sable-companion-common-1.21.1-1.6.0.jar' -d build/deps-sable
cp build/deps-sable/META-INF/jarjar/*.jar deps/ 2>/dev/null || true
{
  find "$LIBS_DIR" -name '*.jar' -type f
  find deps -name '*.jar'
  echo "$BLUEMAP_JAR"
  echo "$SABLE_JAR"
} | paste -sd: > classpath.txt
find src -name '*.java' > sources.txt
java -jar "$ECJ_JAR" -21 -nowarn -proc:none -d build/classes -cp "$(cat classpath.txt)" @sources.txt
cp -r build/classes/* build/jar/
cp -r resources/. build/jar/
python3 - <<'PY'
import os, zipfile
root='build/jar'; out='build/libs/VehicleMap-1.0.0-3d.jar'
os.makedirs('build/libs', exist_ok=True)
if os.path.exists(out): os.remove(out)
with zipfile.ZipFile(out,'w',zipfile.ZIP_DEFLATED) as z:
    for base,_,files in os.walk(root):
        for f in files:
            p=os.path.join(base,f)
            z.write(p, os.path.relpath(p,root))
print('built', out, os.path.getsize(out))
PY
