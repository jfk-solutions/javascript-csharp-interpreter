export const mathOps = new Map(Object.entries({
  Add:'+',Sub:'-',Mul:'*',Div:'/',Rem:'%',And:'&',Or:'|',Xor:'^',Shl:'<<',Shr:'>>',
  Add_Ovf:'+',Sub_Ovf:'-',Mul_Ovf:'*',Add_Ovf_Un:'+',Sub_Ovf_Un:'-',Mul_Ovf_Un:'*',
  Div_Un:'/',Rem_Un:'%',Shr_Un:'>>>'
}));
export const comparisons = new Map(Object.entries({
  Ceq:'==',Clt:'<',Cgt:'>',Clt_Un:'<',Cgt_Un:'>',Beq:'==',Bne_Un:'!=',Blt:'<',Bgt:'>',Ble:'<=',Bge:'>=',
  Blt_Un:'<',Bgt_Un:'>',Ble_Un:'<=',Bge_Un:'>='
}));
export const jumps = new Set(['Br','Brtrue','Brfalse',...[...comparisons.keys()].filter(op=>op.startsWith('B'))]);
export const shifts = new Set(['Shl','Shr','Shr_Un']);
export const conversions = new Map(Object.entries({
  Conv_I4:'int',Conv_U4:'int',Conv_I8:'long',Conv_U8:'long',Conv_R8:'double',Conv_R_Un:'double'
}));
export const opcodes = [
  'Nop','Ret','Dup','Pop','Neg','Not','Ldnull','Ldstr','Switch','Starg','Starg_S',
  'Ldc_R8','Ldc_I8','Ldc_I4','Ldc_I4_S','Ldc_I4_M1',
  ...Array.from({length:9},(_,i)=>'Ldc_I4_'+i),
  ...['Ldarg','Ldloc','Stloc'].flatMap(op=>[op,op+'_S',...[0,1,2,3].map(i=>op+'_'+i)]),
  ...mathOps.keys(),...conversions.keys(),'Ceq','Clt','Cgt','Clt_Un','Cgt_Un',...jumps,...Array.from(jumps,op=>op+'_S'),'Call','Callvirt'
];
