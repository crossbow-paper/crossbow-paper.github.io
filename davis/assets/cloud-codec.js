/* Lossless spatial packing around 16-bit nonlinear coordinate quantization.
   RGB values and edge flags are recovered exactly. No predictions are interpolated. */
globalThis.CloudCodec = (() => {
  function unpack(text,compression) {
    let encoded;
    if (typeof Uint8Array.fromBase64 === 'function') {
      encoded = Uint8Array.fromBase64(text);
    } else {
      const binary = atob(text);
      encoded = new Uint8Array(binary.length);
      for (let i=0; i<binary.length; i++) encoded[i] = binary.charCodeAt(i);
    }
    return compression==='zstd'?fzstd.decompress(encoded):fflate.gunzipSync(encoded);
  }
  function colors(source,frames) {
    const packed=unpack(source.data,source.compression),N=source.count,G=source.points_per_frame,M=Math.ceil(G/8);
    const values=new Uint8Array(N*3);
    for(let axis=0;axis<3;axis++){
      let previous=0;
      for(let i=0;i<N;i++){previous=(previous+packed[axis*N+i])&255;values[i*3+axis]=previous;}
    }
    if(source.encoding==='rgb8_delta_planes'){
      if(N!==G*frames||packed.length!==N*3)throw new Error('Invalid shared color stream.');
      return values;
    }
    if(source.encoding!=='rgb8_delta_planes_sparse'||packed.length!==N*3+frames*M)throw new Error('Invalid shared color stream.');
    const full=new Uint8Array(G*frames*3);let index=0;
    for(let f=0;f<frames;f++)for(let j=0;j<G;j++){
      if(!(packed[N*3+f*M+(j>>3)]&(1<<(j&7))))continue;
      const at=(f*G+j)*3;full[at]=values[index*3];full[at+1]=values[index*3+1];full[at+2]=values[index*3+2];index++;
    }
    if(index!==N)throw new Error('Shared color count mismatch.');
    return full;
  }
  function decodeGeometry(asset,reference,frames,sourceGrid) {
    const spec=asset.cloudCodec,P=asset.D.points,N=P.count,G=spec.reference_points_per_frame,M=spec.reference_mask_bytes_per_frame;
    const packed=unpack(asset.cloud,spec.compression),B=Math.ceil(N/8),edgesAt=spec.geometry_bytes||6*N,masksAt=edgesAt+B;
    if(packed.length!==masksAt+frames*M||reference.length!==frames*G*3)throw new Error('Invalid point cloud stream.');
    const bytes=new Uint8Array(N*16),xyz=new Float32Array(bytes.buffer,0,N*3);
    for(let axis=0;axis<3;axis++){
      let previous=0;const at=axis*N*2;
      for(let i=0;i<N;i++){
        let delta;
        if(spec.layout==='zigzag_bitplanes'){
          let word=0;const bit=i&7,offset=axis*16*B+(i>>3);
          for(let b=0;b<16;b++)word|=((packed[offset+b*B]>>bit)&1)<<b;
          delta=(word>>>1)^-(word&1);
        }else delta=packed[at+i]+(packed[at+N+i]<<8);
        previous=(previous+delta)&65535;
        xyz[i*3+axis]=Math.sinh(spec.lo[axis]+previous*spec.step[axis])*spec.scale;
      }
    }
    for(let i=0;i<N;i++)bytes[15*N+i]=(packed[edgesAt+(i>>3)]>>(i&7))&1;
    const cameraSamples = new Map();
    const sourceSize = asset.D.grid;
    const stride = sourceGrid && Math.ceil(Math.max(sourceSize[0]/sourceGrid[0], sourceSize[1]/sourceGrid[1]));
    let index=0;
    for(let f=0;f<frames;f++){
      const before=index;
      for(let j=0;j<G;j++){
        if(!(packed[masksAt+f*M+(j>>3)]&(1<<(j&7))))continue;
        const src=(f*G+j)*3,dst=12*N+index*3;
        bytes[dst]=reference[src];bytes[dst+1]=reference[src+1];bytes[dst+2]=reference[src+2];
        if (f === 0 && sourceGrid && !bytes[15*N+index]) {
          const col = j % sourceGrid[0], row = Math.floor(j / sourceGrid[0]);
          const z = -xyz[3*index+2];
          // This fixed source lattice is independent of both predictions and playback.
          if (col%3 === 1 && row%3 === 1 && z > 0) {
            cameraSamples.set(j, {
              u: (col*stride+.5)/sourceSize[0], v: (row*stride+.5)/sourceSize[1],
              x: xyz[3*index]/z, y: -xyz[3*index+1]/z, depth: z
            });
          }
        }
        index++;
      }
      if(index-before!==P.frame_counts[f])throw new Error('Point count mismatch in frame '+(f+1));
    }
    if(index!==N)throw new Error('Point cloud count mismatch.');
    return {bytes, cameraSamples};
  }
  function decode(asset, reference, frames) {
    return decodeGeometry(asset, reference, frames).bytes;
  }
  function unpackTracks(bytes,N,T) {
    if (bytes.byteOffset % 4) bytes = bytes.slice();
    const buffer=bytes.buffer;let o=bytes.byteOffset;
    const xy=new Float32Array(buffer,o,N*T*2);o+=N*T*8;
    const xyz=new Float32Array(buffer,o,N*T*3);o+=N*T*12;
    const vis=new Uint8Array(buffer,o,N*T);o+=N*T;
    const rgb=new Uint8Array(buffer,o,N*3);o+=N*3;
    const links=bytes.byteOffset+bytes.byteLength>=o+N*T?new Uint8Array(buffer,o,N*T):null;
    return {N,T,xy,xyz,vis,rgb,links};
  }
  function trackBytes(asset,T) {
    if(asset.encoding!=='float32_xor_byteplanes')return unpack(asset.data);
    const N=asset.count,packed=unpack(asset.data,'zstd'),floatBytes=N*T*20;
    if(packed.length!==floatBytes+N*T*2+N*3)throw new Error('Invalid shared-query track stream.');
    const bytes=new Uint8Array(packed.length),words=new Uint32Array(bytes.buffer,0,N*T*5);
    for(let axis=0;axis<5;axis++)for(let i=0;i<N;i++){
      let previous=0;
      for(let t=0;t<T;t++){
        let value=0;
        for(let b=0;b<4;b++)value|=packed[((axis*4+b)*N+i)*T+t]<<(8*b);
        previous=(previous^value)>>>0;
        const at=axis<2?(i*T+t)*2+axis:N*T*2+(i*T+t)*3+axis-2;
        words[at]=previous;
      }
    }
    bytes.set(packed.subarray(floatBytes),floatBytes);
    return bytes;
  }
  // Shared-query tracks keep the original XYZ, visibility, colors, and trail links.
  function trackGeometry(asset, T) {
    const N = asset.count;
    if (asset.encoding !== 'xyz_float32_xor_byteplanes') {
      return unpackTracks(trackBytes(asset, T), N, T);
    }
    const samples = N*T;
    const packed = unpack(asset.data,'zstd');
    const visStart = samples*12, rgbStart = visStart+samples;
    const linksStart = rgbStart+N*3, maskStart = linksStart+samples;
    if (packed.length !== maskStart+Math.ceil(samples/8)) throw new Error('Invalid 3D track stream.');
    const words = new Uint32Array(samples*3);
    for (let axis=0; axis<3; axis++) {
      for (let i=0; i<N; i++) {
        let previous = 0;
        for (let t=0; t<T; t++) {
          const sample = i*T+t;
          const start = axis*4*samples+sample;
          const delta = packed[start] | (packed[start+samples]<<8) |
                        (packed[start+2*samples]<<16) | (packed[start+3*samples]<<24);
          previous ^= delta;
          words[sample*3+axis] = previous;
        }
      }
    }
    return {N, T, xyz:new Float32Array(words.buffer),
            vis:packed.subarray(visStart,rgbStart), rgb:packed.subarray(rgbStart,linksStart),
            links:packed.subarray(linksStart,maskStart), imageMask:packed.subarray(maskStart)};
  }

  function background(asset, description) {
    const frames = description.num_frames;
    const count = asset.points;
    const {frame_offsets: offsets, frame_counts: frameCounts, count: total} = description.points;
    const raw = unpack(asset.data, asset.compression);
    const start = 4 * count;
    if (asset.layout !== 'fixed_world_v1' || !Number.isInteger(count) || count < 1 ||
        raw.length !== start + Math.ceil(total / 8) || !Number.isInteger(asset.view?.frame) ||
        asset.view.frame < 0 || asset.view.frame >= frames ||
        !Number.isFinite(asset.view.lens?.focalX) || !Number.isFinite(asset.view.lens?.focalY)) {
      throw new Error('Invalid fixed scene stream.');
    }
    const encoded = new DataView(raw.buffer, raw.byteOffset, start);
    const staticIndices = new Uint32Array(count);
    const marked = new Uint8Array(total);
    const moving = raw.subarray(start);
    let previous = 0;
    for (let p = 0; p < count; p++) {
      const delta = encoded.getUint32(4 * p, true);
      previous += delta;
      if (previous >= total || (!delta && p > 0)) throw new Error('Invalid background point index.');
      if (moving[previous >> 3] & (1 << (previous & 7))) throw new Error('A static point is marked as moving.');
      staticIndices[p] = previous;
      marked[previous] = 1;
    }
    const cache = [];
    return {
      view: asset.view,
      marked,
      staticIndices,
      forFrame(frame) {
        if (cache[frame] !== undefined) return cache[frame];
        const first = offsets[frame];
        const end = first + frameCounts[frame];
        const subjects = [];
        for (let point = first; point < end; point++) {
          if (moving[point >> 3] & (1 << (point & 7))) subjects.push(point);
        }
        const indices = new Uint32Array(count + subjects.length);
        indices.set(staticIndices);
        indices.set(subjects, count);
        cache[frame] = indices;
        return indices;
      }
    };
  }


  return {colors, decode, decodeGeometry, tracks: trackGeometry, background};
})();
